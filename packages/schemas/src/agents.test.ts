import { describe, expect, it } from 'vitest';

import {
  ACTION_REQUEST_REASONS,
  actionRequestSchema,
  AGENT_BUDGETS,
  AGENT_RECOMMENDATIONS,
  agentReportSchema,
  chatMessageRequestSchema,
  chatStreamEventSchema,
  createConversationRequestSchema,
  citationSchema,
  createReportRequestSchema,
  decideActionRequestSchema,
  guardianRunRequestSchema,
  ruleOverrideSchema,
} from './agents.js';
import { AUDIT_RESOURCE_TYPES } from './audit.js';
import { ERROR_CODES, ERROR_HTTP_STATUS } from './errors.js';

const RUN_ID = '00000000-0000-4000-8000-000000000101';
const RESULT_ID = '00000000-0000-4000-8000-000000000102';

const citation = {
  source: 'experiment_result',
  id: RESULT_ID,
  field: 'deltaRel',
  value: 0.123,
} as const;

const report = {
  summary: 'The multi-step checkout converted better.',
  recommendation: 'ship_variant',
  findings: [{ text: 'Conversion rose 12.3%.', citations: [citation] }],
  caveats: ['Development traffic only.'],
  analysisRunId: RUN_ID,
  promptVersion: 'report-v1',
  model: 'claude-sonnet-5-5',
  ruleOverrides: [],
  tokens: { input: 1200, output: 300, cache: 0 },
};

describe('agentReportSchema', () => {
  it('004/AC-1.2: agent report requires summary, recommendation, findings with citations, caveats, analysisRunId, prompt version and model', () => {
    expect(agentReportSchema.parse(report)).toEqual(report);
    for (const key of [
      'summary',
      'recommendation',
      'findings',
      'caveats',
      'analysisRunId',
      'promptVersion',
      'model',
      'tokens',
    ] as const) {
      const { [key]: _omitted, ...rest } = report;
      expect(agentReportSchema.safeParse(rest).success, key).toBe(false);
    }
    expect(
      agentReportSchema.safeParse({ ...report, findings: [{ text: 'No citations field' }] })
        .success,
    ).toBe(false);
  });

  it('004/AC-1.2: recommendation accepts only ship_variant, keep_control, keep_running, inconclusive and invalid', () => {
    expect(AGENT_RECOMMENDATIONS).toEqual([
      'ship_variant',
      'keep_control',
      'keep_running',
      'inconclusive',
      'invalid',
    ]);
    for (const recommendation of AGENT_RECOMMENDATIONS) {
      expect(agentReportSchema.safeParse({ ...report, recommendation }).success).toBe(true);
    }
    expect(agentReportSchema.safeParse({ ...report, recommendation: 'ship' }).success).toBe(false);
  });

  it('004/AC-1.2: tokens are non-negative integers', () => {
    expect(
      agentReportSchema.safeParse({ ...report, tokens: { input: -1, output: 0, cache: 0 } })
        .success,
    ).toBe(false);
  });

  it('004/AC-1.3: rule overrides record from, to and rule', () => {
    const override = { from: 'ship_variant', to: 'invalid', rule: 'srm' };
    expect(ruleOverrideSchema.parse(override)).toEqual(override);
    expect(ruleOverrideSchema.safeParse({ from: 'ship_variant', to: 'invalid' }).success).toBe(
      false,
    );
    expect(agentReportSchema.parse({ ...report, ruleOverrides: [override] }).ruleOverrides).toEqual(
      [override],
    );
  });
});

describe('citationSchema', () => {
  it('004/AC-2.1: a citation needs source, id, field and a finite numeric value', () => {
    expect(citationSchema.parse(citation)).toEqual(citation);
    expect(citationSchema.safeParse({ ...citation, value: Number.NaN }).success).toBe(false);
    expect(citationSchema.safeParse({ ...citation, value: Infinity }).success).toBe(false);
    expect(citationSchema.safeParse({ ...citation, value: '0.12' }).success).toBe(false);
    expect(citationSchema.safeParse({ ...citation, id: 'not-a-uuid' }).success).toBe(false);
    expect(citationSchema.safeParse({ ...citation, source: 'flag' }).success).toBe(false);
  });

  it('004/AC-2.1: citation field must be a numeric field of its source', () => {
    expect(citationSchema.safeParse({ ...citation, field: 'pValueAdjusted' }).success).toBe(true);
    expect(citationSchema.safeParse({ ...citation, field: 'variantKey' }).success).toBe(false);
    expect(
      citationSchema.safeParse({ source: 'srm_check', id: RESULT_ID, field: 'pValue', value: 0.4 })
        .success,
    ).toBe(true);
    expect(
      citationSchema.safeParse({ source: 'srm_check', id: RESULT_ID, field: 'deltaRel', value: 1 })
        .success,
    ).toBe(false);
    expect(
      citationSchema.safeParse({
        source: 'experiment_plan',
        id: RESULT_ID,
        field: 'plannedSampleSize',
        value: 14748,
      }).success,
    ).toBe(true);
  });
});

describe('route contracts', () => {
  it('004/AC-1.1: create report request takes environment and optional force', () => {
    expect(createReportRequestSchema.parse({ environment: 'development' })).toEqual({
      environment: 'development',
    });
    expect(createReportRequestSchema.parse({ environment: 'production', force: true }).force).toBe(
      true,
    );
    expect(createReportRequestSchema.safeParse({ environment: 'staging' }).success).toBe(false);
    expect(createReportRequestSchema.safeParse({}).success).toBe(false);
  });

  it('004/AC-3.1: guardian run request takes an analysisRunId', () => {
    expect(guardianRunRequestSchema.parse({ analysisRunId: RUN_ID })).toEqual({
      analysisRunId: RUN_ID,
    });
    expect(guardianRunRequestSchema.safeParse({ analysisRunId: 'x' }).success).toBe(false);
  });

  it('004/AC-5.1: chat message request takes non-empty content', () => {
    expect(chatMessageRequestSchema.parse({ content: 'Why did v2 not win?' }).content).toBe(
      'Why did v2 not win?',
    );
    expect(chatMessageRequestSchema.safeParse({ content: '   ' }).success).toBe(false);
  });

  it('004/AC-1.5: no_analysis_run is a known error code answered with 409', () => {
    expect(ERROR_CODES).toContain('no_analysis_run');
    expect(ERROR_HTTP_STATUS.no_analysis_run).toBe(409);
  });

  it('004/AC-6.3: budget_exhausted is a known error code answered with 429', () => {
    expect(ERROR_CODES).toContain('budget_exhausted');
    expect(ERROR_HTTP_STATUS.budget_exhausted).toBe(429);
  });

  it('004/AC-5.1: a conversation is created for one environment', () => {
    expect(createConversationRequestSchema.parse({ environment: 'production' })).toEqual({
      environment: 'production',
    });
    expect(createConversationRequestSchema.safeParse({}).success).toBe(false);
  });

  it('004/AC-5.1: done may carry the empty data that SSE parsers need', () => {
    expect(chatStreamEventSchema.parse({ event: 'done', data: {} })).toEqual({
      event: 'done',
      data: {},
    });
    expect(chatStreamEventSchema.safeParse({ event: 'done', data: 'x' }).success).toBe(false);
  });

  it('004/AC-2.3: a chat answer that fails grounding has its own error code', () => {
    const event = { event: 'error', data: { code: 'grounding_failed' } };
    expect(chatStreamEventSchema.parse(event)).toEqual(event);
    expect(ERROR_HTTP_STATUS.grounding_failed).toBe(500);
  });

  it('004/AC-5.1: chat stream events are token, citations, error and done', () => {
    expect(chatStreamEventSchema.parse({ event: 'token', data: { text: 'Hi' } }).event).toBe(
      'token',
    );
    expect(chatStreamEventSchema.parse({ event: 'citations', data: [citation] }).event).toBe(
      'citations',
    );
    expect(
      chatStreamEventSchema.parse({ event: 'error', data: { code: 'budget_exhausted' } }).event,
    ).toBe('error');
    expect(chatStreamEventSchema.parse({ event: 'done' }).event).toBe('done');
    expect(chatStreamEventSchema.safeParse({ event: 'progress', data: {} }).success).toBe(false);
    expect(chatStreamEventSchema.safeParse({ event: 'error', data: { code: 'x' } }).success).toBe(
      false,
    );
  });
});

describe('action requests', () => {
  const request = {
    id: RESULT_ID,
    projectId: RUN_ID,
    experimentId: RUN_ID,
    environmentId: RUN_ID,
    kind: 'rollback',
    reason: 'guardrail',
    status: 'pending',
    justification: 'Checkout error rate got worse.',
    citations: [citation],
    agentRunId: RUN_ID,
    decidedBy: null,
    decidedAt: null,
    rejectionReason: null,
    expiresAt: new Date('2026-12-26T00:00:00.000Z'),
    createdAt: new Date('2026-12-23T00:00:00.000Z'),
  };

  it('004/AC-3.6: action request reason accepts guardrail and srm', () => {
    expect(ACTION_REQUEST_REASONS).toEqual(['guardrail', 'srm']);
    expect(actionRequestSchema.parse({ ...request, reason: 'srm' }).reason).toBe('srm');
    expect(actionRequestSchema.safeParse({ ...request, reason: 'other' }).success).toBe(false);
  });

  it('004/AC-4.6: action requests carry expires_at and accept the expired status', () => {
    expect(actionRequestSchema.parse({ ...request, status: 'expired' }).status).toBe('expired');
    const { expiresAt: _omitted, ...rest } = request;
    expect(actionRequestSchema.safeParse(rest).success).toBe(false);
  });

  it('004/AC-4.3: rejecting accepts an optional reason', () => {
    expect(decideActionRequestSchema.parse({ decision: 'approve' })).toEqual({
      decision: 'approve',
    });
    expect(
      decideActionRequestSchema.parse({ decision: 'reject', reason: 'Expected noise' }),
    ).toEqual({ decision: 'reject', reason: 'Expected noise' });
    expect(decideActionRequestSchema.parse({ decision: 'reject' })).toEqual({ decision: 'reject' });
    expect(decideActionRequestSchema.safeParse({ decision: 'expire' }).success).toBe(false);
  });

  it('004/AC-4.2: agent_action_request is an audited resource type', () => {
    expect(AUDIT_RESOURCE_TYPES).toContain('agent_action_request');
  });
});

describe('budgets', () => {
  it('004/NFR-004: per run budgets are 30k/4k tokens for reports and 15k/2k for chat', () => {
    expect(AGENT_BUDGETS.report).toEqual({ inputTokens: 30_000, outputTokens: 4_000 });
    expect(AGENT_BUDGETS.chat).toEqual({ inputTokens: 15_000, outputTokens: 2_000 });
  });
});
