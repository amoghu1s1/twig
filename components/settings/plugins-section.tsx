"use client";

import { RefreshCw, Settings } from "@/components/icons";
import { BrailleSpinner } from "@/components/braille-spinner";
import { PRIVILEGED_PLUGIN_CAPABILITIES, type PluginCapability } from "@/src/core";
import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { SettingsCard, SettingsRow, SettingsSection, Toggle } from "./controls";

export const PLUGIN_TRUST_WARNING = "Only enable plugins you trust. Plugins run trusted local code with broad file and network access; they are not sandboxed. A broken plugin may require restarting Twig.";

export function PluginsSection({ onOpenSettings, origin = "community" }: { onOpenSettings?: (pluginId: string) => void; origin?: "core" | "community" }) {
	const { manager, snapshot } = usePlugins();
	const core = origin === "core";
	const plugins = snapshot.plugins.filter(plugin => plugin.info.origin === origin);
	return <SettingsSection title={core ? "Core plugins" : "Community plugins"} testid={core ? "section-core-plugins" : "section-plugins"}>
		{!core && <>
		<p className="rounded-lg border border-border/60 bg-card/50 px-3 py-2 font-ui text-xs leading-relaxed text-muted-foreground">{PLUGIN_TRUST_WARNING}</p>
		<SettingsCard>
			<details data-testid="plugin-install-help" className="py-2 text-xs text-muted-foreground">
				<summary className="w-fit cursor-pointer list-none font-ui font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground [&::-webkit-details-marker]:hidden">How to install a plugin</summary>
				<ol className="mt-2 list-decimal space-y-1.5 pl-5 leading-relaxed">
					<li>Clone or copy the plugin into the directory below, using its plugin ID as the folder name.</li>
					<li>For source projects, follow the repository’s dependency setup and run <code className="font-mono">npm run build</code>. Prebuilt packages already contain <code className="font-mono">dist/manifest.json</code> and need no build.</li>
					<li>Refresh the list, then enable the plugin. New plugins are disabled by default.</li>
					<li>Restart Twig after changing loaded code. Preserve <code className="font-mono">data/</code> beside <code className="font-mono">dist/</code> when updating.</li>
				</ol>
			</details>
			<div data-testid="plugin-authoring-help" className="flex flex-wrap items-center justify-between gap-3 py-2">
				<div className="min-w-0">
					<h3 className="font-ui text-sm font-medium text-foreground">Build a plugin</h3>
					<p className="text-xs text-muted-foreground">Download the authoring skill for your coding agent.</p>
				</div>
				<Button variant="outline" size="xs" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring">Download authoring skill</a></Button>
			</div>
			<div data-testid="plugin-directory" className="flex items-center justify-between gap-3 py-2">
				<div className="min-w-0 flex-1">
					<p className="font-ui text-xs font-medium text-muted-foreground">Plugins directory</p>
					<code className="mt-0.5 block truncate font-mono text-xs text-foreground select-text" title={snapshot.directory}>{snapshot.directory}</code>
				</div>
				<Button variant="outline" size="icon-sm" aria-label="Refresh plugins" title="Refresh plugins" aria-busy={snapshot.refreshing}
					disabled={!manager || snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)} onClick={() => void manager?.refresh()}>
					{snapshot.refreshing ? <BrailleSpinner label="Refreshing plugins" /> : <RefreshCw aria-hidden="true" />}
				</Button>
			</div>
		</SettingsCard>
		{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words text-xs text-destructive">{conflict.error}</p>)}
		</>}
		{snapshot.error && <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>}
		{snapshot.loading ? <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>
			: plugins.length === 0 ? <p className="text-xs text-muted-foreground">{core ? "No Core plugins available." : "No community plugins installed."}</p>
				: <div className="flex flex-col gap-2.5">{plugins.map(plugin => <PluginRow key={plugin.info.id} plugin={plugin}
					onSettings={() => onOpenSettings?.(plugin.info.id)} />)}</div>}
	</SettingsSection>;
}

function PluginRow({ plugin, onSettings }: { plugin: FrontendPlugin; onSettings: () => void }) {
	const { manager, snapshot } = usePlugins();
	const { info } = plugin;
	const name = info.manifest?.name ?? info.id;
	const caps = info.origin === "community" && info.manifest?.apiVersion === 2 ? info.capabilities : undefined;
	const pendingCaps = caps?.pending ?? [];
	const grantedPrivileged = (caps?.granted ?? []).filter(cap => PRIVILEGED_PLUGIN_CAPABILITIES.has(cap));
	const deniedCaps = caps?.denied ?? [];
	const hasCapabilityControls = pendingCaps.length > 0 || grantedPrivileged.length > 0 || deniedCaps.length > 0;
	const disabled = !manager || plugin.busy || snapshot.refreshing;

	const statusText = plugin.busy ? "Saving…" : plugin.error ? "Error" : plugin.phase === "loading" ? "Loading…" : info.enabled ? "Enabled" : "Disabled";
	const statusColor = plugin.error ? "var(--destructive)" : info.enabled ? "var(--lh-mastered)" : undefined;

	const updateCap = (update: { grant?: PluginCapability[]; revoke?: PluginCapability[] }) => {
		void manager?.updateCapabilities(info.id, update);
	};

	return <div className="rounded-lg border border-border/60 bg-background/40 px-3.5 py-1.5" data-testid={`plugin-${info.id}`}>
		<SettingsRow label={name} hint={info.origin === "community" ? info.manifest?.version : undefined}>
			<div className="flex shrink-0 items-center gap-2">
				<StatusBadge text={statusText} color={statusColor} />
				{info.enabled && <Button type="button" variant="ghost" size="icon-xs" aria-label={`Settings for ${name}`} title={`Settings for ${name}`}
					className="size-7 text-muted-foreground hover:text-foreground"
					onClick={onSettings}><Settings className="size-3.5" aria-hidden="true" /></Button>}
				<Toggle label={`Enable ${name}`} checked={info.enabled} disabled={disabled || (!info.manifest && !info.enabled)} onChange={enabled => void manager?.setEnabled(info.id, enabled)} />
			</div>
		</SettingsRow>
		{info.manifest?.description && <p className="pb-1.5 font-ui text-xs leading-relaxed text-muted-foreground">{info.manifest.description}</p>}
		{hasCapabilityControls && <div className="mb-1.5 mt-1 space-y-1.5 rounded-md border border-border/60 bg-card/50 p-2.5 text-xs" data-testid={`plugin-capabilities-${info.id}`}>
			<p className="font-ui font-medium text-muted-foreground">Privileged permissions</p>
			{pendingCaps.map(cap => <div key={`pending-${cap}`} className="flex items-center justify-between gap-2">
				<span className="min-w-0 truncate"><code className="font-mono">{cap}</code> <span className="text-muted-foreground">(awaiting consent)</span></span>
				<div className="flex shrink-0 items-center gap-1.5">
					<Button variant="outline" size="xs" disabled={disabled} onClick={() => updateCap({ grant: [cap] })}>Allow</Button>
					<Button variant="ghost" size="xs" disabled={disabled} onClick={() => updateCap({ revoke: [cap] })}>Deny</Button>
				</div>
			</div>)}
			{grantedPrivileged.map(cap => <div key={`granted-${cap}`} className="flex items-center justify-between gap-2">
				<span className="min-w-0 truncate"><code className="font-mono">{cap}</code> <span className="text-muted-foreground">(granted)</span></span>
				<Button variant="ghost" size="xs" disabled={disabled} onClick={() => updateCap({ revoke: [cap] })}>Revoke</Button>
			</div>)}
			{deniedCaps.map(cap => <div key={`denied-${cap}`} className="flex items-center justify-between gap-2">
				<span className="min-w-0 truncate"><code className="font-mono">{cap}</code> <span className="text-muted-foreground">(denied)</span></span>
				<Button variant="outline" size="xs" disabled={disabled} onClick={() => updateCap({ grant: [cap] })}>Allow</Button>
			</div>)}
		</div>}
		{plugin.error && <p role="alert" className="pb-1.5 break-words text-xs text-destructive">{plugin.error}</p>}
	</div>;
}
