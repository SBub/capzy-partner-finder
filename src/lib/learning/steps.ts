/**
 * How a piece of background work is cut into steps, without knowing who runs them. The job runner saves
 * the result of every step and repeats only the one that failed; the tests run them one after another.
 * What a step returns must survive JSON.
 */
export type Steps = { run<T>(id: string, work: () => Promise<T>): Promise<T> };
