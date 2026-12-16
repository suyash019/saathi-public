// The signed-in caregiver's own profile: name, phone and timezone (email is the sign-in id).
import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { api, keys } from "../../lib/api";
import { useSession } from "../../lib/session";
import { Button, Card, ErrorNote, cx } from "../ui";
import { Field, inputCls } from "./fields";
import { WORDS } from "../../lib/words";

export default function ProfileCard() {
  const { me } = useSession();
  const qc = useQueryClient();
  const cg = me?.caregiver;
  const [name, setName] = useState(cg?.name ?? "");
  const [phone, setPhone] = useState(cg?.phone ?? "");
  const [tz, setTz] = useState(cg?.timezone ?? "America/New_York");
  const [saved, setSaved] = useState(false);
  const zones = useMemo(() => {
    try {
      return Intl.supportedValuesOf("timeZone");
    } catch {
      return ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "UTC"];
    }
  }, []);
  const save = useMutation({
    mutationFn: () => api("/api/caregiver/profile", { method: "PATCH", body: { name: name.trim(), phone: phone.trim() || null, timezone: tz } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: keys.me });
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
    },
  });
  if (!cg) return null;
  const dirty = name.trim() !== cg.name || (phone.trim() || null) !== (cg.phone ?? null) || tz !== cg.timezone;
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <UserRound size={18} aria-hidden /> Your profile
        </span>
      }
    >
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="cg-name" label="Name">
            <input id="cg-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" className={inputCls} required />
          </Field>
          <Field id="cg-email" label="Email (sign-in)">
            <input id="cg-email" value={cg.email} readOnly className={cx(inputCls, "bg-canvas text-muted")} />
          </Field>
          <Field id="cg-phone" label="Phone" hint="International format, e.g. +15551234567.">
            <input id="cg-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" className={inputCls} />
          </Field>
          <Field id="cg-tz" label="Your timezone" hint={WORDS.timezoneHint}>
            <select id="cg-tz" value={tz} onChange={(e) => setTz(e.target.value)} className={inputCls}>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {save.isError && <ErrorNote error={save.error} />}
        <div className="flex items-center gap-2">
          <Button type="submit" disabled={!dirty || save.isPending || !name.trim()}>
            {save.isPending ? "Saving" : "Save profile"}
          </Button>
          {saved && (
            <span role="status" className="text-sm text-ok">
              Saved
            </span>
          )}
        </div>
      </form>
    </Card>
  );
}
