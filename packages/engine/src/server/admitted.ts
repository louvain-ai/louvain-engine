/**
 * Who a request reads as, and in which org: the server's own readers read in the default org, and a host that serves
 * many orgs from one database names the org with each of its readers. The engine never chooses one.
 */

/** Who a token reads as: a reader, in the org a host named for it, or in the default org when it named none. */
export type Admitted = { readonly principal: string; readonly orgId?: string | undefined };

/**
 * Who a host's token reads as (`ServerOptions.readerOf`): a reader in the default org, or a reader and the org it
 * reads in, for a host that serves many orgs from one database.
 */
export type HostReader = string | { readonly principal: string; readonly orgId: string };

/** Who a host's token writes as, where, and into which collections. Absent `orgId`: the default org. */
export type HostWriter = {
  readonly principal: string;
  readonly orgId?: string;
  readonly collections: readonly string[] | "any";
};
