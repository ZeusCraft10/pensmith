// tests/lib/author-paths.ts — paths an author typed in a paper, for the trace scan's tests.
//
// A LaTeX writer escapes their underscores and angle brackets, and a docx
// stores them as XML. tests/trace-scan.test.ts holds the file such a writer
// makes by hand, and tests/export-trace-scan.test.ts has Pandoc and the offline
// writer make it from these same sentences, so the two must not drift apart.
// No imports: the unit test loads nothing heavy.

/** Paths in prose: the writer escapes the underscores. */
export const AUTHOR_PATHS_PROSE =
  'Barrages change estuaries [@alpha2019]. During training, checkpoints are written to /tmp/run_01/ckpt and the logs to /home/alice/deep_learning/logs for later analysis.';

/** Paths in inline code: the writer escapes the underscores and the angle brackets. */
export const AUTHOR_PATHS_CODE =
  "Barrages change estuaries [@alpha2019]. We cached the features in `/tmp/feature_cache/train.npy` before training, and each user's checkpoints were written under `/home/<user>/runs/exp_01`.";
