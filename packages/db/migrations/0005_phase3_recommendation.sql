CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TYPE "public"."model_kind" AS ENUM('two_tower', 'ranker');--> statement-breakpoint
CREATE TYPE "public"."model_status" AS ENUM('candidate', 'in_experiment', 'production', 'archived');--> statement-breakpoint
ALTER TYPE "public"."audit_resource_type" ADD VALUE 'model_version';--> statement-breakpoint
CREATE TABLE "product_features_online" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment_id" uuid NOT NULL,
	"product_id" text NOT NULL,
	"features" jsonb NOT NULL,
	"feature_schema_version" text NOT NULL,
	"data_through" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_features_online_environment_id_product_id_unique" UNIQUE("environment_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "user_features_online" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"features" jsonb NOT NULL,
	"feature_schema_version" text NOT NULL,
	"data_through" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_features_online_environment_id_user_id_unique" UNIQUE("environment_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "experiment_variant_models" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"experiment_id" uuid NOT NULL,
	"variant_key" text NOT NULL,
	"two_tower_version_id" uuid NOT NULL,
	"ranker_version_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "experiment_variant_models_experiment_id_variant_key_unique" UNIQUE("experiment_id","variant_key")
);
--> statement-breakpoint
CREATE TABLE "model_deployments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"model_version_id" uuid NOT NULL,
	"kind" "model_kind" NOT NULL,
	"environment_id" uuid NOT NULL,
	"status" "model_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_deployments_model_version_id_environment_id_unique" UNIQUE("model_version_id","environment_id")
);
--> statement-breakpoint
CREATE TABLE "model_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" "model_kind" NOT NULL,
	"version" text NOT NULL,
	"artifact_uri" text NOT NULL,
	"artifact_sha256" text NOT NULL,
	"feature_schema_version" text NOT NULL,
	"offline_metrics" jsonb NOT NULL,
	"data_through" timestamp with time zone NOT NULL,
	"trained_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_versions_project_id_kind_version_unique" UNIQUE("project_id","kind","version"),
	CONSTRAINT "model_versions_id_kind_unique" UNIQUE("id","kind")
);
--> statement-breakpoint
CREATE TABLE "product_embeddings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"model_version_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"embedding" vector(64) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_embeddings_model_version_id_product_id_unique" UNIQUE("model_version_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"product_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"price_cents" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"display" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "products_project_id_product_id_unique" UNIQUE("project_id","product_id")
);
--> statement-breakpoint
ALTER TABLE "product_features_online" ADD CONSTRAINT "product_features_online_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_features_online" ADD CONSTRAINT "user_features_online_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "experiment_variant_models" ADD CONSTRAINT "experiment_variant_models_experiment_id_experiments_id_fk" FOREIGN KEY ("experiment_id") REFERENCES "public"."experiments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "experiment_variant_models" ADD CONSTRAINT "experiment_variant_models_two_tower_version_id_model_versions_id_fk" FOREIGN KEY ("two_tower_version_id") REFERENCES "public"."model_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "experiment_variant_models" ADD CONSTRAINT "experiment_variant_models_ranker_version_id_model_versions_id_fk" FOREIGN KEY ("ranker_version_id") REFERENCES "public"."model_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_deployments" ADD CONSTRAINT "model_deployments_environment_id_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_deployments" ADD CONSTRAINT "model_deployments_model_version_kind_fk" FOREIGN KEY ("model_version_id","kind") REFERENCES "public"."model_versions"("id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_versions" ADD CONSTRAINT "model_versions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_embeddings" ADD CONSTRAINT "product_embeddings_model_version_id_model_versions_id_fk" FOREIGN KEY ("model_version_id") REFERENCES "public"."model_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_embeddings" ADD CONSTRAINT "product_embeddings_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "experiment_variant_models_two_tower_version_id_idx" ON "experiment_variant_models" USING btree ("two_tower_version_id");--> statement-breakpoint
CREATE INDEX "experiment_variant_models_ranker_version_id_idx" ON "experiment_variant_models" USING btree ("ranker_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "model_deployments_one_production_idx" ON "model_deployments" USING btree ("environment_id","kind") WHERE "model_deployments"."status" = 'production';--> statement-breakpoint
CREATE INDEX "product_embeddings_product_id_idx" ON "product_embeddings" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "product_embeddings_hnsw_idx" ON "product_embeddings" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "products_project_id_category_idx" ON "products" USING btree ("project_id","category");