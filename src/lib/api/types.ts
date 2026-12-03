/**
 * Helpers over the generated `ApiMethods` map. Method shapes are never written by hand:
 * they come from src/lib/api/generated, produced by `npm run api:generate`.
 */
import type { ApiMethods } from './generated/index.ts';

export type Method = keyof ApiMethods & string;
export type Params<M extends Method> = ApiMethods[M]['params'];
export type Result<M extends Method> = ApiMethods[M]['result'];

/** Element type of a query method's list result (query methods also return an item or a count). */
export type QueryItem<M extends Method> = Extract<Result<M>, readonly unknown[]>[number];

/** The shape of a query item after `select` has picked some top-level fields. */
export type Selected<M extends Method, K extends keyof QueryItem<M>> = Pick<QueryItem<M>, K>;
