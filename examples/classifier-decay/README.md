# Worked example: classifier decay, ML register -> PE register

- `source.md` - the source sentence (ML-engineer register).
- `shift-output.json` - the committed sidecar of a real `isogloss shift` run
  (producer `anthropic:claude-opus-4-8`, blinded judge `openai:gpt-5.6-sol`,
  audience preset `pe-partner`, 2026-08-05).

Reproduce:

```bash
export OPENAI_API_KEY=... ANTHROPIC_API_KEY=...
export ISOGLOSS_PRODUCER=anthropic:claude-opus-4-8
export ISOGLOSS_JUDGES=openai:gpt-5.6-sol
npx tsx src/cli.ts shift examples/classifier-decay/source.md --audience pe-partner \
  --takeaway "The AI system's accuracy degrades over time because the world it operates on changes (customer mix and customer preferences both drift), so the buyer must budget for periodic re-tuning; it is not a one-time purchase."
```

A methodological note captured during this run: on the first pass the producer
was NOT shown the intended takeaway, rephrased the source faithfully, and the
blinded judge correctly FAILED it - the source sentence only implies the
"budget for re-tuning" consequence, and a faithful rephrase of the words alone
dropped the load-bearing implication. The fix (producer sees intent, judges
never do) is now part of the design. The failing run is the gate working.
