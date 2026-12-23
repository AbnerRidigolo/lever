import { relations } from 'drizzle-orm';

import {
  agentActionRequests,
  agentConversations,
  agentMessages,
  agentReports,
  agentRuns,
} from './agents.js';
import { analysisRuns, experimentResults, srmChecks } from './analysis.js';
import { apiKeys } from './api-keys.js';
import { auditLog } from './audit.js';
import { configVersions } from './config-versions.js';
import { experimentEnvironments, experiments, experimentVariants } from './experiments.js';
import { flagEnvironments, flags } from './flags.js';
import { experimentMetrics, metrics } from './metrics.js';
import {
  experimentVariantModels,
  modelDeployments,
  modelVersions,
  productEmbeddings,
} from './models.js';
import { products } from './products.js';
import { environments, projectMembers, projects } from './projects.js';
import { segments } from './segments.js';
import { users } from './users.js';

export const usersRelations = relations(users, ({ many }) => ({
  memberships: many(projectMembers),
}));

export const projectsRelations = relations(projects, ({ many }) => ({
  members: many(projectMembers),
  environments: many(environments),
  segments: many(segments),
  flags: many(flags),
  experiments: many(experiments),
  metrics: many(metrics),
  auditLog: many(auditLog),
  products: many(products),
  modelVersions: many(modelVersions),
}));

export const projectMembersRelations = relations(projectMembers, ({ one }) => ({
  project: one(projects, { fields: [projectMembers.projectId], references: [projects.id] }),
  user: one(users, { fields: [projectMembers.userId], references: [users.id] }),
}));

export const environmentsRelations = relations(environments, ({ one, many }) => ({
  project: one(projects, { fields: [environments.projectId], references: [projects.id] }),
  apiKeys: many(apiKeys),
  flagEnvironments: many(flagEnvironments),
  experimentEnvironments: many(experimentEnvironments),
  configVersions: many(configVersions),
}));

export const apiKeysRelations = relations(apiKeys, ({ one }) => ({
  environment: one(environments, {
    fields: [apiKeys.environmentId],
    references: [environments.id],
  }),
}));

export const segmentsRelations = relations(segments, ({ one }) => ({
  project: one(projects, { fields: [segments.projectId], references: [projects.id] }),
}));

export const flagsRelations = relations(flags, ({ one, many }) => ({
  project: one(projects, { fields: [flags.projectId], references: [projects.id] }),
  environments: many(flagEnvironments),
}));

export const flagEnvironmentsRelations = relations(flagEnvironments, ({ one }) => ({
  flag: one(flags, { fields: [flagEnvironments.flagId], references: [flags.id] }),
  environment: one(environments, {
    fields: [flagEnvironments.environmentId],
    references: [environments.id],
  }),
  segment: one(segments, { fields: [flagEnvironments.segmentId], references: [segments.id] }),
}));

export const experimentsRelations = relations(experiments, ({ one, many }) => ({
  project: one(projects, { fields: [experiments.projectId], references: [projects.id] }),
  segment: one(segments, { fields: [experiments.segmentId], references: [segments.id] }),
  variants: many(experimentVariants),
  environments: many(experimentEnvironments),
  metrics: many(experimentMetrics),
  variantModels: many(experimentVariantModels),
}));

export const experimentVariantsRelations = relations(experimentVariants, ({ one }) => ({
  experiment: one(experiments, {
    fields: [experimentVariants.experimentId],
    references: [experiments.id],
  }),
}));

export const experimentEnvironmentsRelations = relations(experimentEnvironments, ({ one }) => ({
  experiment: one(experiments, {
    fields: [experimentEnvironments.experimentId],
    references: [experiments.id],
  }),
  environment: one(environments, {
    fields: [experimentEnvironments.environmentId],
    references: [environments.id],
  }),
}));

export const auditLogRelations = relations(auditLog, ({ one }) => ({
  project: one(projects, { fields: [auditLog.projectId], references: [projects.id] }),
  actor: one(users, { fields: [auditLog.actorId], references: [users.id] }),
}));

export const configVersionsRelations = relations(configVersions, ({ one }) => ({
  environment: one(environments, {
    fields: [configVersions.environmentId],
    references: [environments.id],
  }),
}));

export const metricsRelations = relations(metrics, ({ one, many }) => ({
  project: one(projects, { fields: [metrics.projectId], references: [projects.id] }),
  experiments: many(experimentMetrics),
}));

export const experimentMetricsRelations = relations(experimentMetrics, ({ one }) => ({
  experiment: one(experiments, {
    fields: [experimentMetrics.experimentId],
    references: [experiments.id],
  }),
  metric: one(metrics, { fields: [experimentMetrics.metricId], references: [metrics.id] }),
}));

export const analysisRunsRelations = relations(analysisRuns, ({ one, many }) => ({
  environment: one(environments, {
    fields: [analysisRuns.environmentId],
    references: [environments.id],
  }),
  results: many(experimentResults),
  srmChecks: many(srmChecks),
}));

export const experimentResultsRelations = relations(experimentResults, ({ one }) => ({
  analysisRun: one(analysisRuns, {
    fields: [experimentResults.analysisRunId],
    references: [analysisRuns.id],
  }),
  experiment: one(experiments, {
    fields: [experimentResults.experimentId],
    references: [experiments.id],
  }),
  environment: one(environments, {
    fields: [experimentResults.environmentId],
    references: [environments.id],
  }),
  metric: one(metrics, { fields: [experimentResults.metricId], references: [metrics.id] }),
}));

export const srmChecksRelations = relations(srmChecks, ({ one }) => ({
  analysisRun: one(analysisRuns, {
    fields: [srmChecks.analysisRunId],
    references: [analysisRuns.id],
  }),
  experiment: one(experiments, {
    fields: [srmChecks.experimentId],
    references: [experiments.id],
  }),
  environment: one(environments, {
    fields: [srmChecks.environmentId],
    references: [environments.id],
  }),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  project: one(projects, { fields: [products.projectId], references: [projects.id] }),
  embeddings: many(productEmbeddings),
}));

export const modelVersionsRelations = relations(modelVersions, ({ one, many }) => ({
  project: one(projects, { fields: [modelVersions.projectId], references: [projects.id] }),
  deployments: many(modelDeployments),
  embeddings: many(productEmbeddings),
}));

export const modelDeploymentsRelations = relations(modelDeployments, ({ one }) => ({
  modelVersion: one(modelVersions, {
    fields: [modelDeployments.modelVersionId],
    references: [modelVersions.id],
  }),
  environment: one(environments, {
    fields: [modelDeployments.environmentId],
    references: [environments.id],
  }),
}));

export const experimentVariantModelsRelations = relations(experimentVariantModels, ({ one }) => ({
  experiment: one(experiments, {
    fields: [experimentVariantModels.experimentId],
    references: [experiments.id],
  }),
  twoTowerVersion: one(modelVersions, {
    fields: [experimentVariantModels.twoTowerVersionId],
    references: [modelVersions.id],
    relationName: 'twoTowerVersion',
  }),
  rankerVersion: one(modelVersions, {
    fields: [experimentVariantModels.rankerVersionId],
    references: [modelVersions.id],
    relationName: 'rankerVersion',
  }),
}));

export const productEmbeddingsRelations = relations(productEmbeddings, ({ one }) => ({
  modelVersion: one(modelVersions, {
    fields: [productEmbeddings.modelVersionId],
    references: [modelVersions.id],
  }),
  product: one(products, { fields: [productEmbeddings.productId], references: [products.id] }),
}));

export const agentRunsRelations = relations(agentRuns, ({ one, many }) => ({
  project: one(projects, { fields: [agentRuns.projectId], references: [projects.id] }),
  environment: one(environments, {
    fields: [agentRuns.environmentId],
    references: [environments.id],
  }),
  reports: many(agentReports),
  messages: many(agentMessages),
  actionRequests: many(agentActionRequests),
}));

export const agentReportsRelations = relations(agentReports, ({ one }) => ({
  agentRun: one(agentRuns, { fields: [agentReports.agentRunId], references: [agentRuns.id] }),
  experiment: one(experiments, {
    fields: [agentReports.experimentId],
    references: [experiments.id],
  }),
  environment: one(environments, {
    fields: [agentReports.environmentId],
    references: [environments.id],
  }),
  analysisRun: one(analysisRuns, {
    fields: [agentReports.analysisRunId],
    references: [analysisRuns.id],
  }),
}));

export const agentConversationsRelations = relations(agentConversations, ({ one, many }) => ({
  project: one(projects, { fields: [agentConversations.projectId], references: [projects.id] }),
  experiment: one(experiments, {
    fields: [agentConversations.experimentId],
    references: [experiments.id],
  }),
  environment: one(environments, {
    fields: [agentConversations.environmentId],
    references: [environments.id],
  }),
  user: one(users, { fields: [agentConversations.userId], references: [users.id] }),
  messages: many(agentMessages),
}));

export const agentMessagesRelations = relations(agentMessages, ({ one }) => ({
  conversation: one(agentConversations, {
    fields: [agentMessages.conversationId],
    references: [agentConversations.id],
  }),
  agentRun: one(agentRuns, { fields: [agentMessages.agentRunId], references: [agentRuns.id] }),
}));

export const agentActionRequestsRelations = relations(agentActionRequests, ({ one }) => ({
  project: one(projects, { fields: [agentActionRequests.projectId], references: [projects.id] }),
  experiment: one(experiments, {
    fields: [agentActionRequests.experimentId],
    references: [experiments.id],
  }),
  environment: one(environments, {
    fields: [agentActionRequests.environmentId],
    references: [environments.id],
  }),
  agentRun: one(agentRuns, {
    fields: [agentActionRequests.agentRunId],
    references: [agentRuns.id],
  }),
  decider: one(users, { fields: [agentActionRequests.decidedBy], references: [users.id] }),
}));
