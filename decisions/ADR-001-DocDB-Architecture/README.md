# ADR-001: DocumentDB as System of Record for DLMS

**Status:** Adopted  
**Date:** 2026-04-24  
**Deciders:** DLMS Core Team  
**Complements:** [ADR-001 (PG edition)](https://github.com/vinomaster/dlms-server-pg/blob/main/decisions/ADR-001-MongoDB-Migration/README.md)

---

## Context

The DLMS project now maintains two AWS-native polyglot implementations alongside the original MongoDB-backed server:

| Repo | System of Record | Search Layer |
|---|---|---|
| `dlms-server` (original) | MongoDB | MongoDB text indexes |
| `dlms-server-pg` | Amazon RDS PostgreSQL | Amazon OpenSearch Service |
| `dlms-server-docdb` *(this repo)* | **Amazon DocumentDB** | **Amazon OpenSearch Service** |

The PG edition (ADR-002 in that repo) evaluated DocumentDB and set it aside in favour of PostgreSQL, citing compliance concerns and the JSONB verbosity trade-off. This ADR re-examines that decision in the context of teams for whom DocumentDB is the *preferred* or *approved* choice, and explains why both implementations are maintained as complementary options.

---

## Why DocumentDB Is a Valid Choice

### 1. Lowest migration friction from MongoDB

DLMS documents are JSON objects stored in collections. DocumentDB speaks the MongoDB 5.0 wire protocol natively — the `DocDBAdapter` in this repo is a direct wire-compatible replacement for the original MongoDB connection, with only TLS and `retryWrites=false` changes required. For teams already operating MongoDB, or teams evaluating DLMS for a MongoDB workload, DocumentDB is the natural path.

### 2. AWS-managed, compliance-friendly

DocumentDB is fully managed by AWS and integrates with:
- **AWS KMS** for encryption at rest and in transit (TLS enforced)
- **AWS IAM** for resource-level permissions and VPC isolation
- **AWS CloudTrail** for audit logging of all management API calls
- **AWS Backup** for automated, cross-region backup and point-in-time restore
- **AWS CloudWatch** for monitoring, alerting, and slow-query profiling

For organisations whose cloud control framework already approves AWS-native managed services, DocumentDB clears compliance requirements that self-managed MongoDB does not.

### 3. Document-native data model with zero schema verbosity

The PG edition stores DLMS documents as JSONB in a relational table. This works well, but complex queries require verbose JSONB path operators (`data->>'field'`, `(data->'nested'->>'key')`). DocumentDB stores documents natively — the query language is identical to the DLMS application's internal filter objects, with zero translation overhead. The `DocDBAdapter.find()` passes the match filter directly to the MongoDB driver with no SQL generation.

### 4. Native `$push`, `$pull`, `$set`, `$unset`

The PG edition's `PgAdapter.updateOne()` emulates MongoDB array operators (`$push`/`$pull`) in JavaScript against JSONB data. DocumentDB executes these operators natively at the database level, providing better atomicity guarantees and simpler adapter code.

### 5. Change streams → zero-ETL to OpenSearch

DocumentDB supports change streams on instance-based clusters. The AWS zero-ETL OpenSearch Ingestion pipeline consumes these change streams continuously, keeping OpenSearch indices up to date without any custom CDC code. This is the same pattern used by the PG edition (which uses DMS/Lambda for CDC from PostgreSQL).

---

## Architecture

```
Client / Browser
      │  HTTPS
      ▼
┌─────────────────────┐
│  AWS ALB            │  (ECS Fargate)
│  ┌───────────────┐  │
│  │  DLMS Server  │  │  Express + TypeScript
│  │  (Node.js)    │  │
│  └──┬─────────┬──┘  │
└─────┼─────────┼──────┘
      │         │
      │         │ dual-write (sync) + zero-ETL CDC (async catch-up)
      ▼         ▼
  ┌──────────┐  ┌─────────────────┐   ┌──────────┐
  │ Amazon   │  │ Amazon          │   │  Amazon  │
  │ DocumentDB│  │ OpenSearch      │   │  S3      │
  │ (SoR)    │  │ Service (Search)│   │ (Files + │
  └──────────┘  └─────────────────┘   │  Backups)│
       ▲                 ▲            └──────────┘
       └─────────────────┘
       OpenSearch Ingestion
       (zero-ETL change streams)
```

**Write path:** Application writes to DocumentDB first (synchronous). The `OsAdapter.indexDoc()` call then updates OpenSearch synchronously for immediate searchability. The zero-ETL pipeline provides an async catch-up safety net.

**Read path — structured:** DocumentDB (consistent).  
**Read path — full-text:** OpenSearch (eventually consistent, typically sub-second).

---

## Trade-offs vs. PG Edition

| Dimension | DocumentDB Edition | PostgreSQL Edition |
|---|---|---|
| Migration from MongoDB | **Minimal** — wire-compatible | High — full rewrite to SQL/JSONB |
| Data model fit | **Native JSON** — no translation | JSONB — some verbosity for complex queries |
| ACID transactions | Document-level | **Full multi-document ACID** |
| Compliance posture | AWS-managed, IAM/KMS | AWS-managed, IAM/KMS + PostgreSQL Licence |
| Full-text search | OpenSearch (same) | OpenSearch (same) |
| Backup / restore | AWS Backup + logical export | RDS snapshots + PITR + logical export |
| Array operator handling | **Native** (`$push`, `$pull`) | JS emulation in PgAdapter |
| Reporting / analytics | Limited (no SQL joins) | **Strong** (full SQL ecosystem) |

Neither edition is universally superior. Use DocumentDB when: native JSON storage, MongoDB familiarity, or minimal migration cost is the priority. Use PostgreSQL when: ACID multi-document transactions, regulatory data-lineage tracing, or SQL-based analytics matter most.

---

## Decision

Maintain `dlms-server-docdb` as the DocumentDB + OpenSearch edition. It provides:

- ✅ 100% DLMS REST API compatibility with `dlms-server` and `dlms-server-pg`
- ✅ AWS-managed document store with full KMS / IAM / CloudWatch integration
- ✅ Native MongoDB wire protocol — minimal adapter code, native array operators
- ✅ OpenSearch for full-text search (identical to PG edition)
- ✅ S3 for attachments and logical backups (identical to PG edition)
- ✅ Zero-ETL OpenSearch Ingestion pipeline via DocumentDB change streams

## Consequences

- ⚠️ No multi-document ACID transactions (DocumentDB 5.0 supports single-document atomicity only)
- ⚠️ Complex cross-collection analytical queries require OpenSearch or external tooling
- ⚠️ OpenSearch writes are eventually consistent relative to DocumentDB (same as PG edition)
- 🔄 Migration from original `dlms-server` (MongoDB) uses the standard `/api/admin/export` + `/api/admin/import` path — no bespoke tooling required
