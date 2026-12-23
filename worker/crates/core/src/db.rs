//! The database as this crate sees it: SQL text and values in, rows out. D1 is behind it in the Worker and SQLite in
//! the tests, so every statement in this crate is run by the tests as it is written.

use serde_json::{Map, Value};

use crate::http::Error;

/// A value bound to a statement.
#[derive(Debug, Clone, PartialEq)]
pub enum Val {
    Null,
    Int(i64),
    Real(f64),
    Text(String),
}

impl From<i64> for Val {
    fn from(v: i64) -> Val {
        Val::Int(v)
    }
}
impl From<f64> for Val {
    fn from(v: f64) -> Val {
        Val::Real(v)
    }
}
impl From<&str> for Val {
    fn from(v: &str) -> Val {
        Val::Text(v.to_string())
    }
}
impl From<&String> for Val {
    fn from(v: &String) -> Val {
        Val::Text(v.clone())
    }
}
impl From<String> for Val {
    fn from(v: String) -> Val {
        Val::Text(v)
    }
}
impl<T: Into<Val>> From<Option<T>> for Val {
    fn from(v: Option<T>) -> Val {
        v.map_or(Val::Null, Into::into)
    }
}

/// The values of a statement: `vals![user_id, now]`.
#[macro_export]
macro_rules! vals {
    ($($v:expr),* $(,)?) => { vec![$($crate::db::Val::from($v)),*] };
}

/// A statement with its values, for a batch.
pub type Stmt = (&'static str, Vec<Val>);

/// A row, by column name. Numbers are read tolerantly: D1 hands every number over as a JavaScript number, so a whole
/// REAL may arrive as an integer and an INTEGER as a float.
#[derive(Debug, Clone)]
pub struct Row(pub Map<String, Value>);

impl Row {
    pub fn opt_int(&self, col: &str) -> Option<i64> {
        let v = self.0.get(col)?;
        v.as_i64().or_else(|| v.as_f64().map(|f| f as i64))
    }

    pub fn int(&self, col: &str) -> i64 {
        self.opt_int(col).unwrap_or(0)
    }

    pub fn real(&self, col: &str) -> f64 {
        self.0.get(col).and_then(Value::as_f64).unwrap_or(0.0)
    }

    pub fn opt_text(&self, col: &str) -> Option<String> {
        self.0.get(col)?.as_str().map(str::to_string)
    }

    pub fn text(&self, col: &str) -> String {
        self.opt_text(col).unwrap_or_default()
    }
}

#[allow(async_fn_in_trait)]
pub trait Db {
    /// The rows of a SELECT.
    async fn query(&self, sql: &str, params: Vec<Val>) -> std::result::Result<Vec<Row>, String>;
    /// Runs one statement; returns the number of rows it changed.
    async fn exec(&self, sql: &str, params: Vec<Val>) -> std::result::Result<u64, String>;
    /// Runs the statements in order as one transaction: all of them happen or none.
    async fn batch(&self, statements: Vec<Stmt>) -> std::result::Result<(), String>;
}

pub(crate) fn db_err(e: String) -> Error {
    Error::Internal(format!("database: {e}"))
}

pub(crate) async fn first(db: &impl Db, sql: &str, params: Vec<Val>) -> Result<Option<Row>, Error> {
    Ok(db.query(sql, params).await.map_err(db_err)?.into_iter().next())
}

pub(crate) async fn all(db: &impl Db, sql: &str, params: Vec<Val>) -> Result<Vec<Row>, Error> {
    db.query(sql, params).await.map_err(db_err)
}

pub(crate) async fn exec(db: &impl Db, sql: &str, params: Vec<Val>) -> Result<u64, Error> {
    db.exec(sql, params).await.map_err(db_err)
}

pub(crate) async fn batch(db: &impl Db, statements: Vec<Stmt>) -> Result<(), Error> {
    db.batch(statements).await.map_err(db_err)
}
