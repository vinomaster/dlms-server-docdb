/**
 * backup/src/index.ts
 *
 * DLMS DocumentDB Edition – Backup & Restore Utilities
 * ─────────────────────────────────────────────────────
 *
 * backup()
 *   1. Exports all documents from every DocumentDB collection via the
 *      native MongoDB Node.js driver (no mongoose).
 *   2. Gzip-compresses the export.
 *   3. Uploads to S3 at s3://<BACKUP_BUCKET>/<prefix>/<label>/<timestamp>.json.gz
 *
 * restore()
 *   1. Downloads a named backup from S3.
 *   2. Decompresses and parses JSON.
 *   3. Drops and re-inserts each collection.
 *   4. Triggers OpenSearch reindex.
 *
 * reindex()
 *   Reads all documents from DocumentDB and pushes them to OpenSearch.
 *   Use after an OpenSearch domain is replaced, or after bulk data changes.
 *
 * listBackups()
 *   Lists available backup keys in S3.
 *
 * Environment variables
 * ─────────────────────
 *   DOCDB_URI            DocumentDB connection URI (required)
 *   DOCDB_DATABASE       Database name (default: "dlms")
 *   DOCDB_TLS_ENABLED    "true" | "false" (default: "true" for AWS)
 *   DOCDB_TLS_CA_FILE    Path to global-bundle.pem (optional)
 *   BACKUP_BUCKET        S3 bucket for backups (required)
 *   BACKUP_PREFIX        S3 key prefix (default: "dlms-backups")
 *   OPENSEARCH_ENDPOINT  OpenSearch cluster URL
 *   OPENSEARCH_USER      HTTP basic auth username (optional)
 *   OPENSEARCH_PASS      HTTP basic auth password (optional)
 *   AWS_REGION           AWS region (default: us-east-1)
 *   S3_ENDPOINT          Custom S3 endpoint for LocalStack (optional)
 */

import { MongoClient, Db } from "mongodb";
import path from "path";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { Client as OsClient } from "@opensearch-project/opensearch";
import { createGzip, createGunzip } from "zlib";
import { Readable } from "stream";
import winston from "winston";

const logger = winston.createLogger({
  level: "info",
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.printf(
      ({ timestamp, level, message }) => `${timestamp} [${level}]: ${message}`
    )
  ),
  transports: [new winston.transports.Console()],
});

// ── Connection helpers ─────────────────────────────────────────────────────────

async function makeDocDB(): Promise<{ client: MongoClient; db: Db }> {
  const uri = process.env.DOCDB_URI;
  if (!uri) throw new Error("DOCDB_URI environment variable is required");

  const tlsEnabled = process.env.DOCDB_TLS_ENABLED !== "false";
  const tlsCAFile =
    process.env.DOCDB_TLS_CA_FILE ??
    path.join(__dirname, "../../certs/global-bundle.pem");

  const tlsOpts = tlsEnabled ? { tls: true, tlsCAFile } : {};

  const client = new MongoClient(uri, {
    ...tlsOpts,
    directConnection: false,
    retryWrites: false,
    serverSelectionTimeoutMS: 10_000,
  });
  await client.connect();
  const db = client.db(process.env.DOCDB_DATABASE ?? "dlms");
  return { client, db };
}

function makeS3(): S3Client {
  const config: any = { region: process.env.AWS_REGION ?? "us-east-1" };
  if (process.env.S3_ENDPOINT) {
    config.endpoint = process.env.S3_ENDPOINT;
    config.forcePathStyle = true;
  }
  return new S3Client(config);
}

function makeOsClient(): OsClient {
  return new OsClient({
    node: process.env.OPENSEARCH_ENDPOINT ?? "http://localhost:9200",
    auth:
      process.env.OPENSEARCH_USER
        ? {
            username: process.env.OPENSEARCH_USER!,
            password: process.env.OPENSEARCH_PASS!,
          }
        : undefined,
  });
}

// ── Backup ─────────────────────────────────────────────────────────────────────

export async function backup(label?: string): Promise<string> {
  const { client, db } = await makeDocDB();
  const s3 = makeS3();
  const bucket = process.env.BACKUP_BUCKET ?? "dlms-backups";
  const prefix = process.env.BACKUP_PREFIX ?? "dlms-backups";
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const key = `${prefix}/${label ?? "auto"}/${timestamp}.json.gz`;

  logger.info("Starting DocumentDB logical backup");

  try {
    // List all collections in the database
    const collectionInfos = await db.listCollections().toArray();
    const collectionNames = collectionInfos.map((c) => c.name);

    const payload: Record<string, any[]> = {
      _meta: [
        {
          version: "1.0",
          timestamp: new Date().toISOString(),
          appName: process.env.APP_NAME ?? "dlms",
          database: db.databaseName,
          collections: collectionNames,
        },
      ],
    };

    let totalDocs = 0;
    for (const name of collectionNames) {
      const docs = await db.collection(name).find({}).toArray();
      // Convert ObjectId _id to string for JSON serialisation
      payload[name] = docs.map((d) => ({
        ...d,
        _id: d._id?.toString(),
      }));
      totalDocs += docs.length;
      logger.info(`  Exported ${docs.length} docs from collection '${name}'`);
    }

    // Gzip and upload to S3
    const json = JSON.stringify(payload, null, 2);
    const gzBuffer = await gzip(Buffer.from(json, "utf-8"));

    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: gzBuffer,
        ContentType: "application/gzip",
        ContentEncoding: "gzip",
        ServerSideEncryption: "aws:kms",
        Metadata: {
          "dlms-timestamp": timestamp,
          "dlms-app": process.env.APP_NAME ?? "dlms",
          "dlms-doc-count": String(totalDocs),
          "dlms-collections": collectionNames.join(","),
        },
      })
    );

    logger.info(`Backup complete: s3://${bucket}/${key}`);
    logger.info(`  Total documents: ${totalDocs}`);
    logger.info(`  Collections: ${collectionNames.join(", ")}`);

    return key;
  } finally {
    await client.close();
  }
}

// ── Restore ────────────────────────────────────────────────────────────────────

export async function restore(s3Key: string, dryRun = false): Promise<void> {
  const s3 = makeS3();
  const bucket = process.env.BACKUP_BUCKET ?? "dlms-backups";

  logger.info(
    `Restoring from s3://${bucket}/${s3Key}${dryRun ? " [DRY RUN]" : ""}`
  );

  // Download and decompress
  const obj = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: s3Key }));
  const compressed = await streamToBuffer(obj.Body as Readable);
  const raw = await gunzip(compressed);
  const data: Record<string, any[]> = JSON.parse(raw.toString("utf-8"));

  const meta = data._meta?.[0] ?? {};
  logger.info(
    `Backup metadata: version=${meta.version}, timestamp=${meta.timestamp}`
  );
  const collections = Object.keys(data).filter((k) => k !== "_meta");
  logger.info(`  Collections: ${collections.join(", ")}`);

  if (dryRun) {
    logger.info("Dry run complete – no data written");
    return;
  }

  const { client, db } = await makeDocDB();
  try {
    for (const name of collections) {
      const docs = data[name];
      if (!Array.isArray(docs) || docs.length === 0) continue;

      // Drop and recreate
      try {
        await db.collection(name).drop();
      } catch {
        // didn't exist — fine
      }

      await db.collection(name).insertMany(docs);
      logger.info(`  Restored ${docs.length} docs → collection '${name}'`);
    }
    logger.info("DocumentDB restore complete");
  } finally {
    await client.close();
  }

  // Reindex OpenSearch
  await reindex();
}

// ── Reindex ────────────────────────────────────────────────────────────────────

export async function reindex(): Promise<void> {
  const { client, db } = await makeDocDB();
  const os = makeOsClient();

  logger.info("Starting OpenSearch reindex from DocumentDB");

  try {
    const collectionInfos = await db.listCollections().toArray();
    const collectionNames = collectionInfos.map((c) => c.name);

    for (const name of collectionNames) {
      const docs = await db.collection(name).find({}).toArray();
      const index = `dlms_${name.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}`;

      // Delete existing index if present
      try {
        await os.indices.delete({ index });
      } catch {
        // didn't exist — fine
      }

      if (docs.length === 0) continue;

      // Create index with DLMS mappings
      await os.indices.create({
        index,
        body: {
          settings: { number_of_shards: 1, number_of_replicas: parseInt(process.env.OPENSEARCH_REPLICAS ?? "1", 10) },
          mappings: {
            dynamic: true,
            properties: {
              _id:         { type: "keyword" },
              state:       { type: "keyword" },
              _collection: { type: "keyword" },
            },
          },
        },
      });

      // Bulk index — convert _id to string
      const body = docs.flatMap((doc) => {
        const id = doc._id?.toString() ?? doc.id;
        const indexed = { ...doc, _id: id, _collection: name };
        return [{ index: { _index: index, _id: id } }, indexed];
      });

      const { body: bulkRes } = await os.bulk({ body, refresh: "wait_for" });
      if (bulkRes.errors) {
        logger.warn(`Some docs failed to index in collection '${name}'`);
      }

      logger.info(`Reindexed ${docs.length} docs → '${index}'`);
    }

    logger.info("OpenSearch reindex complete");
  } finally {
    await client.close();
    await os.close();
  }
}

// ── List backups ───────────────────────────────────────────────────────────────

export async function listBackups(): Promise<string[]> {
  const s3 = makeS3();
  const bucket = process.env.BACKUP_BUCKET ?? "dlms-backups";
  const prefix = process.env.BACKUP_PREFIX ?? "dlms-backups";

  const res = await s3.send(
    new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix })
  );
  return (res.Contents ?? []).map((o) => o.Key!).filter(Boolean);
}

// ── Utility ────────────────────────────────────────────────────────────────────

function gzip(input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const gz = createGzip();
    const chunks: Buffer[] = [];
    gz.on("data", (c) => chunks.push(c));
    gz.on("end", () => resolve(Buffer.concat(chunks)));
    gz.on("error", reject);
    gz.end(input);
  });
}

function gunzip(input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const gz = createGunzip();
    const chunks: Buffer[] = [];
    gz.on("data", (c) => chunks.push(c));
    gz.on("end", () => resolve(Buffer.concat(chunks)));
    gz.on("error", reject);
    gz.end(input);
  });
}

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
