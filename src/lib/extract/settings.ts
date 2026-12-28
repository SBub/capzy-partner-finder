/**
 * The OpenRouter model used when OPENROUTER_MODEL is empty. Small and cheap: this is extraction
 * with quotes, not reasoning. It supports a JSON schema answer and has room for 4 long pages.
 */
export const DEFAULT_OPENROUTER_MODEL = "anthropic/claude-haiku-5.5";

/** Every limit used when reading a firm's website, in one place. */
export const EXTRACT_SETTINGS = {
  modelTimeoutMs: 60_000,
  /** 429, 5xx and connection errors are tried again this many times, waiting longer each time. */
  modelRetries: 2,
  modelBackoffMs: 1_000,
  maxOutputTokens: 8000,
  /** How hard the model thinks. "low" gave careless quotes on real sites; "medium" costs a little more. */
  modelEffort: "medium",

  /** How we identify ourselves to websites. Generic on purpose: no person or project name. */
  userAgent: "Mozilla/5.0 (compatible; research-fetcher/1.0)",
  robotsAgentToken: "research-fetcher",
  fetchTimeoutMs: 10_000,
  /** At most this many bytes are read from one page. */
  maxPageBytes: 300_000,
  /** Home page plus this many more pages of the same site. */
  maxExtraPages: 3,
  maxRedirects: 3,
  /** At most this many characters of one page are saved and shown to the model. */
  maxPageTextChars: 60_000,

  minQuoteChars: 5,
  maxQuoteChars: 600,

  /** The opening line of a call, written from one quote of the firm's own website (src/lib/opening-line). */
  openingLine: {
    minQuoteChars: 12,
    maxQuoteChars: 300,
    minLineChars: 60,
    maxLineChars: 240,
    maxOutputTokens: 4000,
    /** "low" mixed up who "you" is on some real sites; "medium" costs a fraction of a cent more per firm. */
    modelEffort: "medium",
    /** One more try after an answer the checks refused, then the firm gets no opening line. */
    retries: 1,
  },

  /** A website showing 2 to this many accountants is a "small team". Above it the firm is labelled "larger firm": still in the list, with a different person to ask for. */
  smallTeamMax: 15,
} as const;
