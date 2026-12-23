/** The id of the "Set a password" button in Settings → Account. */
export const SET_PASSWORD_ID = 'azu-set-password';

/** Sync needs a profile password: says so and opens the form for it, higher up in Settings. */
export function PasswordFirst({ why }: { readonly why: string }) {
  return (
    <div className="azu-form">
      <p className="azu-callout" role="note">
        {why}
      </p>
      <button
        type="button"
        className="azu-button"
        onClick={() => {
          const target = document.getElementById(SET_PASSWORD_ID);
          // Focus scrolls there; the click opens the form.
          target?.focus();
          target?.click();
        }}
      >
        Set a password
      </button>
    </div>
  );
}
