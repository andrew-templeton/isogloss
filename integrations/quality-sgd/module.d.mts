/** Concrete structural contract; importing the adapter does not install or execute a host. */
export interface IsoglossOptions {
  terms: string[];
  cap: number;
  foldWords: number;
  audienceId?: string;
  scope?: string;
}
export interface IsoglossContext {
  artifact: { id: string; digest: string; data: unknown };
  environmentDigest: string;
  signal: AbortSignal;
  available?: { schemas: string[]; capabilities: string[] };
}
export interface IsoglossContract {
  protocol: 'quality-sgd.assertion/v1';
  implementation: { id: string; version: string; digest: string };
  configuration: { terms: string[]; cap: number; foldWords: number; cost: Record<string, number> };
  applicability: { audienceId: string; scope: string; language: string; audienceValidity: string };
  statementDigest: string;
  input: {
    schemaId: 'quality-sgd.text'; schemaVersion: '1';
    schema: { kind: 'string'; minLength: number };
    path: string[]; capabilities: string[];
  };
  evaluatorDigest: string;
}
export interface IsoglossCard {
  id: string; version: string; title: string; path: string[]; claim: string;
  evidenceKind: 'deterministic';
  input: { schemas: string[]; capabilities: string[]; description: string };
  assumptions: string[]; guarantees: string[]; doesNotGuarantee: string[];
  requires: string[]; costUpperBound: Record<string, number>;
  calibration: { status: 'not-applicable'; evidence: string[]; scope: string };
}
export interface IsoglossModule {
  id: string; version: string; includes: string[];
  assertions: {
    card: IsoglossCard; contract: IsoglossContract;
    evaluate(context: IsoglossContext): Promise<{
      status: 'pass' | 'fail';
      findings: { address: string; message: string; evidence: string[] }[];
      evidence: string[];
      loss: { lower: number; upper: number; unit: string };
      actualCost: Record<string, number>;
    }>;
  }[];
}
export function isoglossModule(options: IsoglossOptions, cost?: Record<string, number>): IsoglossModule;
