//! OAuth for an installed desktop app: system browser, PKCE and a loopback redirect
//! (DESIGN.md §9.3, Windows). Opening the browser and storing the refresh token belong to the
//! caller.

use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::drive::{SCOPE, agent, transport_error};
use crate::{Cancel, CloudError, crypto};

/// How long the person has to finish signing in in the browser.
pub const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

pub struct Client {
    id: String,
    /// Google issues desktop clients a "secret" and requires it at the token endpoint. It
    /// ships inside the app, so it protects nothing by itself; PKCE does.
    secret: String,
    auth_url: String,
    token_url: String,
}

pub struct Tokens {
    pub access: String,
    pub expires_in: Duration,
    /// Present after a sign-in; a refresh usually returns none.
    pub refresh: Option<String>,
}

#[derive(Deserialize)]
struct TokenAnswer {
    access_token: String,
    expires_in: u64,
    refresh_token: Option<String>,
    scope: Option<String>,
}

impl Client {
    pub fn google(id: &str, secret: &str) -> Self {
        Client {
            id: id.into(),
            secret: secret.into(),
            auth_url: "https://accounts.google.com/o/oauth2/v2/auth".into(),
            token_url: "https://oauth2.googleapis.com/token".into(),
        }
    }

    /// `hint` is the address of the account this profile is already linked to, if any.
    pub fn sign_in(
        &self,
        hint: Option<&str>,
        open_browser: impl FnOnce(&str) -> Result<(), CloudError>,
        cancel: &Cancel,
        timeout: Duration,
    ) -> Result<Tokens, CloudError> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(local)?;
        listener.set_nonblocking(true).map_err(local)?;
        let redirect = format!(
            "http://127.0.0.1:{}",
            listener.local_addr().map_err(local)?.port()
        );
        let verifier = URL_SAFE_NO_PAD.encode(crypto::random::<48>()?);
        let state = URL_SAFE_NO_PAD.encode(crypto::random::<24>()?);
        let mut url = format!(
            "{}?{}",
            self.auth_url,
            query(&[
                ("client_id", &self.id),
                ("redirect_uri", &redirect),
                ("response_type", "code"),
                ("scope", SCOPE),
                ("code_challenge", &challenge(&verifier)),
                ("code_challenge_method", "S256"),
                ("state", &state),
                ("access_type", "offline"),
                // `consent`, or Google leaves out the refresh token on a second sign-in.
                // `select_account`, so someone who picked the wrong account can pick again.
                ("prompt", "consent select_account"),
            ])
        );
        if let Some(address) = hint {
            url.push('&');
            url.push_str(&query(&[("login_hint", address)]));
        }
        open_browser(&url)?;
        let code = wait_for_code(&listener, &state, cancel, Instant::now() + timeout)?;
        let answer = self.token(&[
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("code_verifier", &verifier),
            ("redirect_uri", &redirect),
            ("client_id", &self.id),
            ("client_secret", &self.secret),
        ])?;
        // Google lets people untick a scope on the consent page.
        if !answer
            .scope
            .as_deref()
            .is_some_and(|s| s.split(' ').any(|s| s == SCOPE))
        {
            return Err(CloudError::Unauthorized);
        }
        if answer.refresh_token.is_none() {
            return Err(CloudError::Protocol("Google sent no refresh token".into()));
        }
        Ok(tokens(answer))
    }

    pub fn refresh(&self, refresh_token: &str) -> Result<Tokens, CloudError> {
        self.token(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("client_id", &self.id),
            ("client_secret", &self.secret),
        ])
        .map(tokens)
    }

    fn token(&self, form: &[(&str, &str)]) -> Result<TokenAnswer, CloudError> {
        let mut res = agent()
            .post(&self.token_url)
            .send_form(form.iter().copied())
            .map_err(transport_error)?;
        let status = res.status().as_u16();
        let body = res
            .body_mut()
            .with_config()
            .limit(64 << 10)
            .read_to_vec()
            .map_err(transport_error)?;
        match status {
            200 => serde_json::from_slice(&body)
                .map_err(|_| CloudError::Protocol("unreadable token answer".into())),
            400 | 401 => {
                let v: serde_json::Value = serde_json::from_slice(&body).unwrap_or_default();
                match v.get("error").and_then(|e| e.as_str()) {
                    Some("invalid_grant") => Err(CloudError::Unauthorized),
                    _ => Err(CloudError::Protocol(
                        "Google refused this app's sign-in settings".into(),
                    )),
                }
            }
            429 => Err(CloudError::RateLimited { retry_after: None }),
            500..=599 => Err(CloudError::Server(status.to_string())),
            _ => Err(CloudError::Protocol(format!("status {status}"))),
        }
    }
}

fn tokens(a: TokenAnswer) -> Tokens {
    Tokens {
        access: a.access_token,
        expires_in: Duration::from_secs(a.expires_in),
        refresh: a.refresh_token,
    }
}

fn local(e: std::io::Error) -> CloudError {
    CloudError::Protocol(format!("could not wait for the sign-in: {}", e.kind()))
}

fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn query(pairs: &[(&str, &str)]) -> String {
    let enc = |s: &str| {
        s.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                    char::from(b).to_string()
                }
                _ => format!("%{b:02X}"),
            })
            .collect::<String>()
    };
    pairs
        .iter()
        .map(|(k, v)| format!("{k}={}", enc(v)))
        .collect::<Vec<_>>()
        .join("&")
}

fn decode(s: &str) -> Option<String> {
    let mut out = Vec::new();
    let mut bytes = s.bytes();
    while let Some(b) = bytes.next() {
        match b {
            b'%' => {
                let hex = [bytes.next()?, bytes.next()?];
                out.push(u8::from_str_radix(std::str::from_utf8(&hex).ok()?, 16).ok()?);
            }
            b'+' => out.push(b' '),
            c => out.push(c),
        }
    }
    String::from_utf8(out).ok()
}

fn wait_for_code(
    listener: &TcpListener,
    state: &str,
    cancel: &Cancel,
    deadline: Instant,
) -> Result<String, CloudError> {
    loop {
        cancel.check()?;
        if Instant::now() >= deadline {
            return Err(CloudError::Timeout);
        }
        match listener.accept() {
            Ok((stream, _)) => {
                if let Some(outcome) = answer_browser(stream, state) {
                    return outcome;
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(e) => return Err(local(e)),
        }
    }
}

/// `None` for anything that is not this sign-in's redirect (a favicon request, another local
/// program, a wrong `state`): the listener keeps waiting.
fn answer_browser(mut stream: TcpStream, state: &str) -> Option<Result<String, CloudError>> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .ok()?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return None,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
        }
        if buf.len() > 16 << 10 {
            return None;
        }
    }
    let params =
        redirect_params(&buf).filter(|p| p.get("state").map(String::as_str) == Some(state));
    let Some(params) = params else {
        reply(&mut stream, "404 Not Found", "Nothing here.");
        return None;
    };
    match params.get("code") {
        Some(code) if !code.is_empty() => {
            reply(
                &mut stream,
                "200 OK",
                "Signed in. You can close this tab and go back to Questline.",
            );
            Some(Ok(code.clone()))
        }
        _ => {
            reply(
                &mut stream,
                "200 OK",
                "Not signed in. You can close this tab and go back to Questline.",
            );
            Some(Err(CloudError::Cancelled))
        }
    }
}

fn redirect_params(request: &[u8]) -> Option<HashMap<String, String>> {
    let line = std::str::from_utf8(request).ok()?.lines().next()?;
    let target = line.strip_prefix("GET /?")?.split(' ').next()?;
    target
        .split('&')
        .map(|kv| {
            let (k, v) = kv.split_once('=')?;
            Some((decode(k)?, decode(v)?))
        })
        .collect()
}

fn reply(stream: &mut TcpStream, status: &str, text: &str) {
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_http::{Reply, Request, parse_form, serve};

    fn client(answer: serde_json::Value, status: u16) -> Client {
        let origin = serve(move |req: &Request| {
            let form = parse_form(std::str::from_utf8(&req.body).unwrap());
            assert_eq!(form["client_id"], "test-client");
            if form["grant_type"] == "authorization_code" {
                assert_eq!(form["code"], "the/code");
                assert!(form["code_verifier"].len() >= 43);
            }
            Reply::json(status, answer.clone())
        });
        Client {
            id: "test-client".into(),
            secret: "test-secret".into(),
            auth_url: "https://auth.invalid/auth".into(),
            token_url: format!("{origin}/token"),
        }
    }

    fn browse(url: &str, path: String) {
        let params = parse_form(url.split_once('?').unwrap().1);
        let addr = params["redirect_uri"]
            .strip_prefix("http://")
            .unwrap()
            .to_owned();
        std::thread::spawn(move || {
            let mut s = TcpStream::connect(addr).unwrap();
            write!(s, "GET {path} HTTP/1.1\r\nHost: x\r\n\r\n").unwrap();
            let _ = s.read_to_end(&mut Vec::new());
        });
    }

    fn state_of(url: &str) -> String {
        parse_form(url.split_once('?').unwrap().1)["state"].clone()
    }

    #[test]
    fn pkce_challenge_matches_rfc_7636() {
        assert_eq!(
            challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
    }

    #[test]
    fn sign_in_exchanges_the_redirected_code() {
        let c = client(
            serde_json::json!({ "access_token": "at", "expires_in": 3600, "refresh_token": "rt", "scope": SCOPE }),
            200,
        );
        let t = c
            .sign_in(
                None,
                |url| {
                    assert!(url.contains("code_challenge_method=S256"));
                    assert!(url.contains("drive.appdata"));
                    assert!(!url.contains("test-secret"));
                    browse(url, format!("/?state={}&code=the%2Fcode", state_of(url)));
                    Ok(())
                },
                &Cancel::default(),
                Duration::from_secs(10),
            )
            .unwrap();
        assert_eq!(t.access, "at");
        assert_eq!(t.refresh.as_deref(), Some("rt"));
    }

    #[test]
    fn a_redirect_with_the_wrong_state_is_ignored() {
        let c = client(serde_json::json!({}), 200);
        let r = c.sign_in(
            None,
            |url| {
                browse(url, "/?state=forged&code=evil".into());
                Ok(())
            },
            &Cancel::default(),
            Duration::from_millis(800),
        );
        assert_eq!(r.err(), Some(CloudError::Timeout));
    }

    #[test]
    fn saying_no_in_the_browser_cancels() {
        let c = client(serde_json::json!({}), 200);
        let r = c.sign_in(
            None,
            |url| {
                browse(
                    url,
                    format!("/?state={}&error=access_denied", state_of(url)),
                );
                Ok(())
            },
            &Cancel::default(),
            Duration::from_secs(10),
        );
        assert_eq!(r.err(), Some(CloudError::Cancelled));
    }

    #[test]
    fn a_sign_in_without_the_drive_scope_is_refused() {
        let c = client(
            serde_json::json!({ "access_token": "at", "expires_in": 3600, "refresh_token": "rt", "scope": "openid" }),
            200,
        );
        let r = c.sign_in(
            None,
            |url| {
                browse(url, format!("/?state={}&code=the%2Fcode", state_of(url)));
                Ok(())
            },
            &Cancel::default(),
            Duration::from_secs(10),
        );
        assert_eq!(r.err(), Some(CloudError::Unauthorized));
    }

    #[test]
    fn a_revoked_refresh_token_asks_for_a_new_sign_in() {
        let c = client(serde_json::json!({ "error": "invalid_grant" }), 400);
        assert_eq!(c.refresh("old").err(), Some(CloudError::Unauthorized));
        let c = client(serde_json::json!({}), 503);
        assert!(matches!(
            c.refresh("old").err(),
            Some(CloudError::Server(_))
        ));
    }
}
