//! Embeds packages/storage-sqlite/src/migrations/*.sql, the single source of the schema
//! (DESIGN.md §5), so the Rust start-up runner and the TypeScript tests apply the same files.

use std::{env, fs, path::PathBuf};

fn main() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let dir = manifest.join("../../../../../packages/storage-sqlite/src/migrations");
    let dir = dir.canonicalize().expect("migrations directory not found");
    println!("cargo:rerun-if-changed={}", dir.display());

    let mut files: Vec<(u32, String, PathBuf)> = fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| {
            let path = e.ok()?.path();
            let name = path.file_name()?.to_str()?.to_owned();
            let stem = name.strip_suffix(".sql")?;
            let (num, label) = stem.split_once('_')?;
            if num.len() != 3 {
                return None;
            }
            Some((num.parse().ok()?, label.to_owned(), path))
        })
        .collect();
    files.sort_by_key(|f| f.0);

    let mut out = String::from("pub static EMBEDDED: &[crate::migrations::Migration] = &[\n");
    for (version, name, path) in &files {
        println!("cargo:rerun-if-changed={}", path.display());
        out.push_str(&format!(
            "    crate::migrations::Migration {{ version: {version}, name: {name:?}, sql: include_str!({:?}) }},\n",
            path.display().to_string()
        ));
    }
    out.push_str("];\n");
    fs::write(
        PathBuf::from(env::var("OUT_DIR").unwrap()).join("migrations.rs"),
        out,
    )
    .unwrap();
}
