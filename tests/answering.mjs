import { createRequire } from "node:module";

const { DummyDriver, Kysely, PostgresAdapter, PostgresQueryCompiler } =
  createRequire(
    new URL("../packages/foundation/package.json", import.meta.url),
  )("kysely");

// A database that gives each query the rows chosen by the test.
export const answering = (rows) =>
  new Kysely({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: () => undefined,
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createDriver: () =>
        Object.assign(new DummyDriver(), {
          acquireConnection: async () => ({
            executeQuery: async (query) => ({ rows: rows(query) }),
          }),
        }),
    },
  });
