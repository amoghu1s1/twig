"use client";

import { ArrowLeftIcon } from "@/components/icons";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { PluginMountPoint } from "@/components/plugins";
import { PluginSettingsRows } from "@/components/plugin-ui-host";
import { SettingsSection } from "./controls";

/** Plugin persistence belongs to the registration; the host only presents it. */
export function PluginSettingsPage({ plugin, onBack }: { plugin: FrontendPlugin; onBack?: () => void }) {
	const { info, settings } = plugin;
	const name = info.manifest?.name ?? info.id;
	const parentLabel = info.origin === "core" ? "Core plugins" : "Community plugins";
	return <SettingsSection
		title={name}
		hint={info.manifest?.description}
		action={onBack ? (
			<button
				type="button"
				onClick={onBack}
				className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-ui text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			>
				<ArrowLeftIcon className="size-3" />
				{parentLabel}
			</button>
		) : undefined}
		testid={`section-plugin-${info.id}`}
	>
		{plugin.error && <p role="alert" className="break-words text-xs text-destructive">{plugin.error}</p>}
		{plugin.phase === "loading" ? <p role="status" className="text-xs text-muted-foreground">Loading plugin settings…</p>
			: plugin.phase === "error" ? !plugin.error && <p role="alert" className="text-xs text-destructive">Plugin settings could not be loaded.</p>
				: !settings ? <p className="text-xs text-muted-foreground">No settings available.</p>
					: typeof settings === "function" ? <PluginMountPoint pluginId={info.id} mount={settings} label={`${name} settings`} />
						: <PluginSettingsRows schema={settings} />}
	</SettingsSection>;
}
