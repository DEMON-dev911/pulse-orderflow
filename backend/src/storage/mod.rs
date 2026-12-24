use rusqlite::Connection;
pub mod historical;
pub mod recovery;
pub mod replay;
pub mod writer;

pub fn open(path: &str) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open(path)?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         PRAGMA temp_store=MEMORY;
         PRAGMA cache_size=-64000;
         PRAGMA busy_timeout=5000;",
    )?;
    conn.execute_batch(include_str!("../../migrations/0001_init.sql"))?;
    Ok(conn)
}
