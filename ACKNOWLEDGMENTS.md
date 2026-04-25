# Acknowledgements

## Claude

The following PROMPT was used with `Claude` (claude.ai) to produce the initial commits for the [DLMS DocumentDB Server](https://github.com/vinomaster/dlms-server-docdb) and [DLMS DocumentDB Sample App](https://github.com/vinomaster/dlms-sample-docdb) repos:

> Document Lifecycle Management System (DLMS) is an open source project that enables the creation of applications that depend on document and NoSql data workflow management and search. The project includes a [Server Repo](https://github.com/discoverfinancial/dlms-server) and a [Sample Application Tutorial](https://github.com/discoverfinancial/dlms-sample). We now have two PolyGlot versions as well. The new Polyglot versions, aside from the changes to the backend DB infrastructure, are feature compatible with the originals. We now seek to produce two new repos representing a backend AWS DocumentDB+OpenSearch approach while keeping the feature compatibility requirement in place with the original code.

[ADR-002-DocDB-OpenSearch](./decisions/ADR-002-DocDB-OpenSearch/README.md) provides the architecture rationale for the DocumentDB edition.

[ADR-001-DocDB-Architecture](./decisions/ADR-001-DocDB-Architecture/README.md) compares the DocumentDB and PostgreSQL editions and explains when to choose each.

## Prior Art

The DocumentDB edition is structurally parallel to the [dlms-server-pg](https://github.com/vinomaster/dlms-server-pg) PolyGlot edition, which replaced MongoDB with RDS PostgreSQL + OpenSearch. The `docMgr.ts` business logic, all controllers, auth modules, and the OpenSearch adapter are preserved verbatim from that edition. The only substitution is `PgAdapter` → `DocDBAdapter`.
