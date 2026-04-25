# OpenSearch Ingestion pipeline template
# Used by the (commented-out) aws_osis_pipeline Terraform resource.
# Performs initial full load + continuous change stream sync from DocumentDB → OpenSearch.
#
# Template variables (injected by Terraform templatefile()):
#   docdb_endpoint, secret_arn, os_endpoint, s3_bucket, s3_region,
#   sts_role_arn, collection, index_name

version: "2"
documentdb-pipeline:
  source:
    documentdb:
      acknowledgments: true
      host: "${docdb_endpoint}"
      port: 27017
      authentication:
        username: ${{aws_secrets:docdb_creds:username}}
        password: ${{aws_secrets:docdb_creds:password}}
      aws:
        sts_role_arn: "${sts_role_arn}"
        region: "${s3_region}"
      s3_bucket: "${s3_bucket}"
      s3_region: "${s3_region}"
      collections:
        - collection: "${collection}"
          export: true
          stream: true
  sink:
    - opensearch:
        hosts: ["${os_endpoint}"]
        index: "${index_name}"
        index_type: custom
        document_id: "$${getMetadata(\"primary_key\")}"
        action: "$${getMetadata(\"opensearch_action\")}"
        aws:
          sts_role_arn: "${sts_role_arn}"
          region: "${s3_region}"
          serverless: false
