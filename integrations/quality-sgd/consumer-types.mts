// Compile in a consumer with separately installed isogloss and quality-gate-sgd.
import type { AssertionModule } from 'quality-gate-sgd'
import { compileGate } from 'quality-gate-sgd'
import { isoglossModule } from 'isogloss/quality-sgd'
const module: AssertionModule = isoglossModule({ terms: ['posterior'], cap: 4, foldWords: 180,
  audienceId: 'business-reader-v1', scope: 'decision-summary' })
compileGate([module], ['isogloss'], { required: ['isogloss.text-folds'], advisory: [] })
