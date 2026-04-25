# ADR-002: Replace MongoDB with AWS DocumentDB + OpenSearch Architecture

**Status:** Proposed  
**Date:** 2026-04-24  
**Deciders:** DLMS Core Team  
**Supersedes:** [MONGO Preference](https://github.com/discoverfinancial/dlms-server#setup-the-db)  
**Complements:** [dlms-server-pg ADR-002](https://github.com/vinomaster/dlms-server-pg/blob/main/decisions/ADR-002-Polyglot-Architecture/README.md)

---

## Context

The DLMS project now provides two AWS-native polyglot alternatives to the original MongoDB-backed server. This ADR documents the DocumentDB + OpenSearch edition. It exists alongside — not instead of — the PostgreSQL edition. Both are feature-compatible with the original DLMS REST API.

| Concern with original MongoDB | Detail |
|---|---|
| **Compliance & regulatory ambiguity** | MongoDB's SSPL licence and proprietary Atlas control plane create legal uncertainty in regulated industries |
| **Data consistency & governance** | Lack of true ACID multi-document transactions complicates SOX, PCI-DSS requirements |
| **Operational & cost complexity** | Self-managed MongoDB clusters require specialist expertise; Atlas pricing scales non-linearly |
| **Search & analytics limitations** | MongoDB text search lags purpose-built search engines in relevance, faceting, and analytics |

## Decision

We adopt a **DocumentDB + OpenSearch** polyglot model:

```
┌──────────────────────────────────────────────────────────────────┐
│                       DLMS Application Layer                     │
│    DocMgr  ──── DocDBAdapter (duck-types PgCollection API) ────  │
│                 OsAdapter (identical to PG edition)              │
└─────────────────────┬───────────────────────────┬───────────────┘
                      │                           │
           ┌──────────▼──────────┐    ┌───────────▼──────────┐
           │  Amazon DocumentDB  │    │  Amazon OpenSearch    │
           │  5.0 (MongoDB wire) │    │  Service 2.x         │
           │  (System of Record) │    │  (Search Layer)      │
           └──────────┬──────────┘    └──────────────────────┘
                      │  change streams (zero-ETL)        ▲
                      └───────────────────────────────────┘
                      │
           ┌──────────▼──────────┐
           │  Amazon S3          │
           │  (Attachments +     │
           │   Logical Backups)  │
           └─────────────────────┘
```

### Component responsibilities

**Amazon DocumentDB 5.0** — System of Record  
- All document CRUD operations write to DocumentDB first (MongoDB 5.0 wire protocol)
- Native JSON document storage — no JSONB translation layer required
- Native `$push`, `$pull`, `$set`, `$unset` operators handled at DB level
- AWS-managed: KMS encryption, IAM, VPC isolation, CloudWatch, AWS Backup
- Change streams enabled for zero-ETL ingestion into OpenSearch

**Amazon OpenSearch Service 2.x** — Search Layer  
- Identical role and API to the PG edition's OpenSearch layer
- Every write triggers a synchronous `indexDoc()` call before HTTP response returns
- Zero-ETL OpenSearch Ingestion pipeline provides async catch-up via change streams
- `/api/docs/:type/search` endpoint exposes full-text, fuzzy, cross-collection search
- `/api/admin/reindex` rebuilds all indices from DocumentDB at any time

**Amazon S3** — Binary & Backup Storage  
- File attachments stored as S3 objects; metadata only in DocumentDB
- Logical JSON backups (gzip-compressed) via `dlms-backup backup` CLI
- Server-side encryption with KMS; versioned lifecycle-managed backup bucket

**Amazon ECS Fargate** — Compute  
- Stateless container; IAM task roles for least-privilege access
- `DOCDB_TLS_ENABLED=true` + bundled global-bundle.pem for TLS to DocumentDB
- Auto-scales on CPU; minimum 2 tasks in production

## Consequences

### Positive
- ✅ DocumentDB is AWS-native and fully managed — no SSPL/commercial licence concerns
- ✅ MongoDB wire protocol compatibility minimises migration effort from original `dlms-server`
- ✅ Native JSON storage — no JSONB verbosity, queries pass through unchanged
- ✅ Native array operators (`$push`/`$pull`) — simpler adapter, better atomicity than JS emulation
- ✅ Full-text search quality equals the PG edition (same OpenSearch layer)
- ✅ 100% backwards-compatible DLMS REST API — only environment variables change
- ✅ Zero-ETL change stream pipeline for resilient async OpenSearch sync

### Negative / Trade-offs
- ⚠️ No multi-document ACID transactions (DocumentDB is single-document atomic only)
- ⚠️ Weaker SQL-ecosystem analytics compared to PostgreSQL edition
- ⚠️ OpenSearch writes are eventually consistent relative to DocumentDB (same as PG edition)
- ⚠️ DocumentDB is AWS-proprietary — less portable than open-source PostgreSQL

### Neutral
- 🔄 Migration from original `dlms-server` uses `/api/admin/export` + `/api/admin/import` — no bespoke tooling
- 🔄 Choosing between DocumentDB and PostgreSQL editions is a deployment-time decision; application code is identical

## Alternatives Considered

| Alternative | Reason not chosen for this edition |
|---|---|
| **RDS PostgreSQL** | Valid choice — documented in `dlms-server-pg`. Preferred when multi-document ACID, SQL analytics, or PostgreSQL licence matter more. |
| **MongoDB Atlas on AWS** | Addresses operational burden but not the licence/compliance/search concerns |
| **DynamoDB** | Key-value access pattern mismatch with DLMS document model and state machine queries |
| **Aurora PostgreSQL** | See RDS PostgreSQL reasoning above |

## Comparison: DocumentDB Edition vs. PostgreSQL Edition

| | DocumentDB Edition | PostgreSQL Edition |
|---|---|---|
| **Best for** | Teams migrating from MongoDB; JSON-native workloads | Teams needing ACID, SQL analytics, open-source stack |
| **Migration cost** | Low — wire-compatible | High — full SQL/JSONB rewrite |
| **ACID scope** | Single-document | Multi-document |
| **Query language** | MongoDB filter objects (native) | JSONB path operators (verbose for deep nesting) |
| **Array operators** | Native DB-level | JS emulation in adapter |
| **Search** | OpenSearch (identical) | OpenSearch (identical) |
| **Backup** | AWS Backup + logical export | RDS PITR + logical export |
| **Licence** | AWS-proprietary | PostgreSQL (open-source) |
