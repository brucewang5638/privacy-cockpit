//! 用量索引的数据模型、计价、增量聚合和查询。客户端发现、授权与调度留在桌面端。
//! 调用方负责传入已授权的数据源和数据库路径。
pub mod antigravity_pricing;
pub mod pricing;
pub mod query;
pub mod schema;
pub mod state_machine;
pub mod types;
