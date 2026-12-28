/** Every limit and threshold of the city search, in one place. Change them here, not in the code. */
export const SEARCH_SETTINGS = {
  /** Business type codes that mean accounting, bookkeeping or tax advice. */
  accountingSic: ["69201", "69202", "69203"],
  /** Business type code a company gives itself when it is dormant. */
  dormantSic: "99999",

  /**
   * The city is the bounding box of the place in Ordnance Survey Open Names, widened on every side by
   * this many metres so that suburbs and nearby towns are kept: a sales team calling a city also wants
   * the firms just outside it. A firm found from two cities is still one record.
   */
  cityMarginMeters: 8000,

  /** Companies House allows 600 requests per 5 minutes, which is one every 500 ms. We go a little slower. */
  chMinGapMs: 550,
  /** Firms per Companies House page. A stop loses at most one page. */
  chPageSize: 500,

  /** How long one worker holds a search. Longer than one step, so a crashed worker frees it by itself. */
  leaseMs: 90_000,
  /** This many failed steps in a row end the search as "failed". */
  maxStepErrors: 5,

  /**
   * When is an address a shared or virtual office, so that the companies there are NOT counted as clients?
   * - maxOtherAccountingFirms: another accounting firm at the same address, not linked to this one by a
   *   common director or owner, means we cannot tell whose clients the companies are. 0 = none allowed.
   * - maxCompaniesAtAddress: a solo accountant or small team rarely acts as the registered office of more
   *   than a few hundred companies; far above that it is usually a formation agent or a mail address.
   *   300 is a starting guess, not proof. Lower it if virtual offices still get through.
   */
  sharedOffice: { maxOtherAccountingFirms: 0, maxCompaniesAtAddress: 300 },

  /**
   * "Dormant" by accounts type needs one request per client company, so it is done only for the
   * firms at the top of the order. The others are checked by the dormant business type code only.
   */
  dormantCheckTopFirms: 20,

  /**
   * Facts from Companies House younger than this are not asked for again by a repeat search,
   * and a website read within this time is not read again. So a repeat search only does what is new.
   */
  recheckAfterDays: 30,

  /**
   * Google Text Search returns at most 60 results per query, so we ask once per postcode district.
   * Each page is billed at Google's highest Text Search rate (website and phone are asked for):
   * the cap keeps one city to at most maxQueries x pagesPerQuery requests.
   */
  places: { maxQueries: 60, pagesPerQuery: 3 },
  /**
   * Finding the website of Companies House firms by web search: the firms with the largest client
   * estimate first, at most maxFirms per search, `together` firms at the same time.
   * Per firm: one search for name + registered postcode, and if no site is proven, one for name + city.
   * Of each search at most maxUrls results are looked at (after the blocklist), and at most maxSites
   * different websites are read to check the proof: the home page and up to proofPages contact, legal
   * and about pages. A website known through the firm's (or its practice's) map listing is checked first.
   */
  findWebsites: {
    maxFirms: 150,
    together: 4,
    maxUrls: 10,
    maxSites: 3,
    proofPages: 4,
    /**
     * When the way of looking changes so much that earlier misses are worth one more try, set this to
     * that moment: firms looked for before it are looked for again, even inside the 30 days.
     */
    methodSince: "2026-12-28T11:36:02Z",
  },
  /**
   * The web search itself, through OpenRouter's web search plugin. The cheapest setup that returns
   * result addresses: the "parallel" engine in "turbo" mode costs $0.001 per search for up to 10 results
   * (December 2026), plus a fraction of a cent for the model, which we do not need: the smallest model,
   * with its answer cut off at once. Only the result addresses are used.
   */
  webSearch: {
    model: "openai/gpt-4.1-nano",
    engine: "parallel",
    mode: "turbo",
    maxResults: 10,
    maxOutputTokens: 16,
    timeoutMs: 30_000,
  },
  /**
   * Search results on these hosts are never a firm's own website: registers, company-data sites,
   * directories, review and map sites, social networks, job and news sites. A host matches when it is
   * the pattern or a subdomain of it; a pattern ending in "." matches any country ending.
   */
  notOwnSite: [
    "gov.uk",
    "service.gov.uk",
    "ico.org.uk",
    "icaew.com",
    "accaglobal.com",
    "aat.org.uk",
    "att.org.uk",
    "tax.org.uk",
    "cimaglobal.com",
    "icas.com",
    "aia.org.uk",
    "icpa.org.uk",
    "ifa.org.uk",
    "opencorporates.com",
    "endole.co.uk",
    "company-information.",
    "companycheck.co.uk",
    "checkcompany.co.uk",
    "companieslist.co.uk",
    "bizdb.co.uk",
    "ukcompanydir.com",
    "pomanda.com",
    "northdata.com",
    "dnb.com",
    "creditsafe.com",
    "datalog.co.uk",
    "globaldatabase.com",
    "find-and-update.",
    "companieshouse.",
    "companiesintheuk.co.uk",
    "duedil.com",
    "bizapedia.com",
    "zoominfo.com",
    "crunchbase.com",
    "rocketreach.co",
    "apollo.io",
    "cbetta.com",
    "192.com",
    "opengovuk.com",
    "getthedata.com",
    "uk-businessdirectory.co.uk",
    "plimsoll.co.uk",
    "company-check.co.uk",
    "ukdata.com",
    "vat-search.co.uk",
    "yell.com",
    "thomsonlocal.com",
    "scoot.co.uk",
    "cylex-uk.co.uk",
    "hotfrog.co.uk",
    "freeindex.co.uk",
    "yelp.",
    "bark.com",
    "unbiased.co.uk",
    "vouchedfor.co.uk",
    "trustpilot.com",
    "trustatrader.com",
    "checkatrade.com",
    "reviews.io",
    "glassdoor.",
    "indeed.",
    "misterwhat.co.uk",
    "businessmagnet.co.uk",
    "brownbook.net",
    "nearfinderuk.com",
    "theaccountancy.co.uk",
    "accountancyage.com",
    "findanaccountant.",
    "accountantsnearme.",
    "approvedbusiness.co.uk",
    "locallife.co.uk",
    "thebestof.co.uk",
    "yably.co.uk",
    "facebook.com",
    "linkedin.com",
    "twitter.com",
    "x.com",
    "instagram.com",
    "youtube.com",
    "tiktok.com",
    "pinterest.",
    "threads.net",
    "google.",
    "bing.com",
    "apple.com",
    "mapquest.com",
    "waze.com",
    "openstreetmap.org",
    "what3words.com",
    "streetcheck.co.uk",
    "wikipedia.org",
    "exa.ai",
    "amazon.",
    "ebay.",
    "bbc.co.uk",
    "xero.com",
    "quickbooks.intuit.com",
    "intuit.com",
    "sage.com",
    "freeagent.com",
    "axel.trade",
    "doogal.co.uk",
    "indexuk.com",
    "accountingfirms.co.uk",
    "ukaccountingfirms.co.uk",
    "fca.org.uk",
    "auditregister.org.uk",
    "whoruns.co.uk",
    "reachbound.uk",
    "charitycommission.gov.uk",
    "bizify.co.uk",
    "ukphonebook.com",
    "firmsworld.com",
    "tuugo.co.uk",
    "wixsite.com",
    "wordpress.com",
    "blogspot.com",
    "weebly.com",
    "godaddysites.com",
    "business.site",
    "sites.google.com",
  ],
  /** Reading a firm's home page to look for its company number. */
  siteCheck: { timeoutMs: 8_000, maxBytes: 400_000 },

  /**
   * Reading websites with the AI: every firm with a known website, one model call each.
   * maxFirms is only a safety cap for one search. `together` websites are read at the same time.
   */
  extract: { maxFirms: 400, together: 4 },

  /** Looking for the company number on saved pages: at most this many of a firm's newest pages. */
  link: { maxPagesPerFirm: 12 },
} as const;
