/**
 * Runs one engine action of the execution screen: the screen is re-read afterwards (success or
 * refusal) and a refusal is shown in plain words. An action that went through only in part returns
 * the sentences to show. Resolves true when nothing was refused.
 */
export type RunAction = (where: string, action: () => Promise<string[] | void>) => Promise<boolean>;
