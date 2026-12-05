/**
 * Orgs, from the terminal: `./engine org add <slug>` makes one, `remove <slug>` deletes it and everything loaded into
 * it, and `list` names each. One database holds many orgs, each read alone: `--org <slug>` on `ingest` and `search`
 * names the one a command works in, and with none named it works in `default`, the org the schema makes, which is never
 * removed. The command names the org; the engine never chooses one.
 */
import { createOrg, deleteOrg, listOrgs, OrgRefused, orgIdOf } from "@louvain/engine";
import { openHost } from "@louvain/engine/open-host";
import { PluginRefused } from "@louvain/engine-core";
import { openEngine } from "./engine.js";
import { stopOn, usage } from "./stop.js";

const USAGE = "usage: ./engine org add <slug> | remove <slug> | list";
const [command, slug, ...extra] = process.argv.slice(2);
const one = slug !== undefined && extra.length === 0;
if (!((command === "add" || command === "remove") && one) && !(command === "list" && !slug))
  usage(USAGE);
const engine = await openEngine(openHost).catch(stopOn(PluginRefused));
await run()
  .catch(stopOn(OrgRefused))
  .finally(() => engine.close());

async function run(): Promise<void> {
  const { sql } = engine.store;
  if (command === "list") for (const org of await listOrgs(sql)) console.log(org);
  else if (command === "add") {
    await createOrg(sql, slug as string);
    console.log(`${slug} is made: load into it with ./engine ingest <source> --org ${slug} …`);
  } else await remove(slug as string);
}

/** The org named `slug` deleted with everything loaded into it: its records, their passages and keyword entries. */
async function remove(slug: string): Promise<void> {
  const orgId = await orgIdOf(engine.store.sql, slug);
  if (orgId === null) throw new OrgRefused(`there is no org named "${slug}"`);
  await deleteOrg(engine.writes, orgId);
  console.log(`${slug} is removed, with everything loaded into it.`);
}
