import type { LoadContext, SourceMeta } from "../capability/types";

export type DiscoveryAdmission = <T extends { _source: SourceMeta }>(item: T) => T | undefined;

interface ExecutablePolicy {
	allows(file: string, cwd?: string, project?: boolean, canonical?: string): boolean;
	discoveryAdmission(id: string, ctx: LoadContext): DiscoveryAdmission | undefined;
}

// A product entry may install an admission policy before loading the CLI. SDK
// callers and the upstream CLI never install one.
export let executablePolicy: ExecutablePolicy | undefined;
export let productCliEntry = false;

export function enterProductCli(policy: ExecutablePolicy | undefined): void {
	productCliEntry = true;
	executablePolicy = policy;
}
