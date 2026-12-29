import { useEffect, useState, type ReactNode } from "react";
import { Lock, Zap } from "lucide-react";
import { notifyError } from "@/app/notify";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BALANCE_MAX, HOLD_TIMES, type ModSettings } from "@/gp200/lib/mod-service.mjs";
import { cn } from "@/lib/utils";
import { useDevice, usePedalName } from "@/state/device";
import { useScenes } from "@/state/scenes";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";

/** "0 dB", or the side the balance cuts, as the pedal writes it ("L -3dB"). */
const balanceLabel = (dB: number): string => (dB === 0 ? "0 dB" : `${dB > 0 ? "L" : "R"} -${Math.abs(dB)} dB`);
/** Left cut hardest first, the middle, right cut hardest last. */
const BALANCES = Array.from({ length: 2 * BALANCE_MAX + 1 }, (_, i) => BALANCE_MAX - i);

/**
 * The GP-Snap mod's own settings (GLOBAL on the pedal), only while a pedal running it is connected: each change is
 * stored by the pedal and read back. Same layout as Pedal settings.
 */
export function ModSettingsPanel({ offline }: { offline: boolean }) {
  const mod = useDevice((s) => (s.features.includes("modSettings") ? s.mod : null));
  const canWrite = useDevice((s) => s.features.includes("modSettingsWrite"));
  const settings = useScenes((s) => s.settings);
  const pedal = usePedalName();
  const [saving, setSaving] = useState(false);

  // The pedal announces a Tap Tempo change only: read the others again when the screen opens.
  useEffect(() => {
    if (mod) void useScenes.getState().refreshSettings();
  }, [mod]);

  if (!mod || offline) return null;
  const { caps, label } = mod;
  const disabled = !canWrite || saving || !settings;

  const change = async (patch: Partial<ModSettings>) => {
    setSaving(true);
    try {
      await useScenes.getState().changeSettings(patch);
    } catch (e) {
      notifyError(t`Couldn't change the ${label} setting`, e);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      aria-label={t`Mod settings`}
      className="relative grid grid-cols-1 min-[1100px]:grid-cols-[220px_minmax(0,1fr)] items-start gap-y-4 overflow-hidden rounded-xl bg-faceplate px-7 py-6 shadow-[inset_0_0_0_1px_var(--seam)] min-[1360px]:grid-cols-[280px_minmax(0,1fr)_236px]"
    >
      <div className="min-w-0">
        <h2 className="mb-1.5 text-xl leading-[1.1] font-bold tracking-[-0.01em] text-balance">{label}</h2>
        <p className="max-w-[240px] text-sm text-pretty text-silkscreen-3">
          <Trans>What the mod adds to GLOBAL on the {pedal}. Shared by every preset.</Trans>
        </p>
      </div>

      <div className="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-5 min-[1100px]:border-l min-[1100px]:px-4 min-[1360px]:border-r">
        <Choice
          label={t`Tap tempo`}
          hint={settings?.tapTempo === "disabled" ? t`TAP is CTRL 4 in scene mode` : settings?.tapTempo === "global" ? t`The tapped tempo stays when you change presets` : t`Each preset starts at its own tempo`}
          value={settings?.tapTempo}
          options={[["preset", t`Patch`], ["global", t`Global`], ...(caps.tapDisabled ? [["disabled", t`Disabled`] as const] : [])]}
          disabled={disabled}
          onChange={(tapTempo) => void change({ tapTempo })}
        />
        {caps.gestures && (
          <>
            <Choice
              label={t`Scene footswitches`}
              hint={settings?.sceneFs === "midi" ? t`The footswitches keep their GLOBAL function; the screen shows CTRL 1-4 and scenes A to D for a MIDI controller` : settings?.sceneFs === "pedal" ? t`Each footswitch keeps its GLOBAL function; A to D play the scenes` : t`CTRL 1-4 above, scenes A to D below`}
              value={settings?.sceneFs}
              options={[["gpsnap", "GP-Snap"], ["pedal", t`Pedal`], ...(caps.midiFs ? [["midi", "CTRL + MIDI"] as const] : [])]}
              disabled={disabled}
              onChange={(sceneFs) => void change({ sceneFs })}
            />
            <Choice
              label={t`Hold time`}
              hint={t`How long a footswitch is held`}
              value={settings && String(settings.holdTime)}
              options={HOLD_TIMES.map((s) => [String(s), `${s} s`] as const)}
              disabled={disabled}
              onChange={(s) => void change({ holdTime: Number(s) })}
            />
          </>
        )}
        {caps.suite && (
          <>
            <Choice
              label={t`Tuner`}
              hint={t`The look of the tuner screen`}
              value={settings?.tuner}
              options={[["matrix", "Matrix"], ["boxes", "Boxes"]]}
              disabled={disabled}
              onChange={(tuner) => void change({ tuner })}
            />
            <Choice
              label={t`Output balance`}
              hint={t`Lowers one main output; the USB audio stays as it is`}
              value={settings && String(settings.balance)}
              options={BALANCES.map((dB) => [String(dB), balanceLabel(dB)] as const)}
              disabled={disabled}
              onChange={(dB) => void change({ balance: Number(dB) })}
            />
          </>
        )}
      </div>

      <div className="col-span-full flex flex-col gap-2 border-t pt-3.5 text-sm min-[1360px]:col-span-1 min-[1360px]:border-t-0 min-[1360px]:pt-0 min-[1360px]:pl-6">
        <span className={cn("flex items-center gap-1.5 font-[550] text-silkscreen-2", !canWrite && "opacity-45")}>
          {canWrite ? <Zap className="size-3.5" aria-hidden /> : <Lock className="size-3.5" aria-hidden />}
          {canWrite ? t`Changes apply immediately` : t`This version of the mod lets Tone Studio read its settings only`}
        </span>
        <span className="text-xs text-pretty text-silkscreen-3"><Trans>The pedal stores each change, and Tone Studio reads it back.</Trans></span>
      </div>
    </section>
  );
}

interface ChoiceProps<V extends string> {
  label: string;
  hint: ReactNode;
  /** null or undefined: not read yet */
  value: V | null | undefined;
  options: readonly (readonly [V, string])[];
  disabled: boolean;
  onChange(value: V): void;
}

function Choice<V extends string>({ label, hint, value, options, disabled, onChange }: ChoiceProps<V>) {
  return (
    <div className="flex w-[168px] flex-col gap-1.5">
      <span className="text-xs font-medium tracking-wide text-silkscreen-3 uppercase">{label}</span>
      <Select value={value ?? ""} onValueChange={(v) => onChange(v as V)} disabled={disabled}>
        <SelectTrigger className="h-8 w-full" aria-label={label}>
          <SelectValue placeholder={t`Not reported`} />
        </SelectTrigger>
        <SelectContent>
          {options.map(([v, text]) => (
            <SelectItem key={v} value={v}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className="text-xs text-pretty text-silkscreen-4">{hint}</span>
    </div>
  );
}
