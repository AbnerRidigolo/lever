// Registers the hand-written ONNX test models as test-v1 and test-v2 (spec 003, plan-quality D4)
// for end-to-end runs and the k6 bench, while ml/ does not exist. Never for real models.
//
//   services/recommendation/node_modules/.bin/tsx infra/lakehouse/reco-register-test-models.ts \
//     [development|production] [candidate|in_experiment|production]
//
// Reads DATABASE_URL, LAKE_S3_* and LEVER_MODELS_BUCKET like services/recommendation (defaults
// match infra/docker-compose.yml). Idempotent; the logic and its integration test live in
// services/recommendation (scripts/register-test-models.ts, test/register-test-models.test.ts).
import { runRegisterTestModelsCli } from '../../services/recommendation/scripts/register-test-models.ts';

await runRegisterTestModelsCli(process.argv.slice(2));
