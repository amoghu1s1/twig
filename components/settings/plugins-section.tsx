"use client";

import { RefreshCw, Settings } from "@/components/icons";
import { BrailleSpinner } from "@/components/braille-spinner";
import { PRIVILEGED_PLUGIN_CAPABILITIES, type PluginCapability } from "@/src/core";
import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection, Toggle } from "./controls";

export const PLUGIN_TRUST_WARNING = "Only enable plugins you trust. Plugins run trusted local code with broad file and network access; they are not sandboxed. A broken plugin may require restarting Twig.";

export function PluginsSection({ onOpenSettings, origin = "community" }: { onOpenSettings?: (pluginId: string) => void; origin?: "core" | "community" }) {
	const { manager, snapshot } = usePlugins();
	const core = origin === "core";
	const plugins = snapshot.plugins.filter(plugin => plugin.info.origin === origin);
	return <SettingsSection title={core ? "Core plugins" : "Community plugins"} testid={core ? "section-core-plugins" : "section-plugins"}>
		{!core && <>
		<p className="font-prose text-sm text-muted-foreground">{PLUGIN_TRUST_WARNING}</p>
		<details data-testid="plugin-install-help" className="text-xs text-muted-foreground">
			<summary className="w-fit cursor-pointer list-none text-muted-foreground underline underline-offset-2 hover:text-foreground [&::-webkit-details-marker]:hidden">How to install a plugin</summary>
			<ol className="mt-2 list-decimal space-y-2 pl-5">
				<li>Clone or copy the plugin into the directory below, using its plugin ID as the folder name.</li>
				<li>For source projects, follow the repository’s dependency setup and run <code>npm run build</code>. Prebuilt packages already contain <code>dist/manifest.json</code> and need no build.</li>
				<li>Refresh the list, then enable the plugin. New plugins are disabled by default.</li>
				<li>Restart Twig after changing loaded code. Preserve <code>data/</code> beside <code>dist/</code> when updating.</li>
			</ol>
		</details>
		<div data-testid="plugin-authoring-help" className="space-y-2 border-t border-border/60 pt-3">
			<h3 className="text-xs font-medium text-foreground">Build a plugin</h3>
			<p className="font-prose text-sm text-muted-foreground">Download the authoring skill for your coding agent.</p>
			<Button variant="outline" size="sm" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring">Download authoring skill</a></Button>
		</div>
		<div data-testid="plugin-directory" className="border-t border-border/60 pt-3">
			<p className="text-xs text-muted-foreground">Plugins directory</p>
			<div className="mt-1 flex items-center gap-3">
				<code className="min-w-0 flex-1 break-all text-xs select-text">{snapshot.directory}</code>
				<Button variant="outline" size="icon-sm" aria-label="Refresh plugins" title="Refresh plugins" aria-busy={snapshot.refreshing}
					disabled={!manager || snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)} onClick={() => void manager?.refresh()}>
					{snapshot.refreshing ? <BrailleSpinner label="Refreshing plugins" /> : <RefreshCw aria-hidden="true" />}
				</Button>
			</div>
		</div>
		{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words text-xs text-destructive">{conflict.error}</p>)}
		</>}
		{snapshot.error && <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>}
		{snapshot.loading ? <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>
			: plugins.length === 0 ? <p className="text-xs text-muted-foreground">{core ? "No Core plugins available." : "No community plugins installed."}</p>
				: plugins.map(plugin => <PluginRow key={plugin.info.id} plugin={plugin}
					onSettings={() => onOpenSettings?.(plugin.info.id)} />)}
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

	const updateCap = (update: { grant?: PluginCapability[]; revoke?: PluginCapability[] }) => {
		void manager?.updateCapabilities(info.id, update);
	};

	return <div className="border-t border-border/60 pt-3" data-testid={`plugin-${info.id}`}>
		<SettingsRow label={name} hint={[info.origin === "community" ? info.manifest?.version : undefined, plugin.busy ? "Saving…" : plugin.error ? "Error" : plugin.phase === "loading" ? "Loading…" : info.enabled ? "Enabled" : "Disabled"].filter(Boolean).join(" · ")}>
			<div className="flex shrink-0 items-center gap-2">
				{info.enabled && <Button type="button" variant="ghost" size="icon-xs" aria-label={`Settings for ${name}`} title={`Settings for ${name}`}
					className="size-7 text-muted-foreground hover:text-foreground"
					onClick={onSettings}><Settings className="size-3.5" aria-hidden="true" /></Button>}
				<Toggle label={`Enable ${name}`} checked={info.enabled} disabled={disabled || (!info.manifest && !info.enabled)} onChange={enabled => void manager?.setEnabled(info.id, enabled)} />
			</div>
		</SettingsRow>
		{info.manifest?.description && <p className="mt-1 font-prose text-sm text-muted-foreground">{info.manifest.description}</p>}
		{hasCapabilityControls && <div className="mt-2 space-y-1.5 rounded-sm border border-border/60 p-2 text-xs" data-testid={`plugin-capabilities-${info.id}`}>
			<p className="font-medium text-muted-foreground">Privileged permissions</p>
			{pendingCaps.map(cap => <div key={`pending-${cap}`} className="flex items-center justify-between gap-2">
				<span className="min-w-0 truncate"><code>{cap}</code> <span className="text-muted-foreground">(awaiting consent)</span></span>
				<div className="flex shrink-0 items-center gap-1.5">
					<Button variant="outline" size="xs" disabled={disabled} onClick={() => updateCap({ grant: [cap] })}>Allow</Button>
					<Button variant="ghost" size="xs" disabled={disabled} onClick={() => updateCap({ revoke: [cap] })}>Deny</Button>
				</div>
			</div>)}
			{grantedPrivileged.map(cap => <div key={`granted-${cap}`} className="flex items-center justify-between gap-2">
				<span className="min-w-0 truncate"><code>{cap}</code> <span className="text-muted-foreground">(granted)</span></span>
				<Button variant="ghost" size="xs" disabled={disabled} onClick={() => updateCap({ revoke: [cap] })}>Revoke</Button>
			</div>)}
			{deniedCaps.map(cap => <div key={`denied-${cap}`} className="flex items-center justify-between gap-2">
				<span className="min-w-0 truncate"><code>{cap}</code> <span className="text-muted-foreground">(denied)</span></span>
				<Button variant="outline" size="xs" disabled={disabled} onClick={() => updateCap({ grant: [cap] })}>Allow</Button>
			</div>)}
		</div>}
		{plugin.error && <p role="alert" className="mt-2 break-words text-xs text-destructive">{plugin.error}</p>}
	</div>;
}
