/** Create / edit one messaging group: name, description and members (people, teams, org units). */
import { Building2, User, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { RecipientPicker, recipientKey } from "@/components/messaging/RecipientPicker";
import { messagingErrorText } from "@/components/messaging/messaging-format";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { visibleOrgCode } from "@/lib/display";
import {
  type GroupMemberKind,
  type MessagingGroup,
  type RecipientOption,
  saveMessagingGroup,
} from "@/services/messaging-service";
import { listOrgTree } from "@/services/org-node-service";
import { pushAppToast } from "@/store/app-toast-store";

interface OrgUnitOption {
  id: number;
  label: string;
}

function memberOf(m: MessagingGroup["members"][number]): RecipientOption {
  return {
    kind: m.kind,
    id: m.ref_id,
    label: m.label,
    detail: visibleOrgCode(m.code) || null,
    member_count: null,
  };
}

export function MessagingGroupDialog({
  open,
  group,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  /** The group being edited; null creates one. */
  group: MessagingGroup | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation("messaging");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [members, setMembers] = useState<RecipientOption[]>([]);
  const [orgUnits, setOrgUnits] = useState<OrgUnitOption[] | null>(null);
  const [orgPick, setOrgPick] = useState<string>("");
  const [errors, setErrors] = useState<{ name?: string; members?: string }>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(group?.name ?? "");
    setDescription(group?.description ?? "");
    setMembers(group ? group.members.map(memberOf) : []);
    setErrors({});
    setServerError(null);
    setOrgPick("");
  }, [open, group]);

  // Org units come from the organisation tree (needs the organisation view right).
  useEffect(() => {
    if (!open || orgUnits !== null) return;
    let cancelled = false;
    listOrgTree()
      .then((rows) => {
        if (!cancelled) {
          setOrgUnits(
            rows
              .filter((r) => r.node.status === "active")
              .map((r) => ({ id: r.node.id, label: r.node.name })),
          );
        }
      })
      .catch(() => {
        if (!cancelled) setOrgUnits([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, orgUnits]);

  const taken = new Set(members.map(recipientKey));
  const availableUnits = (orgUnits ?? []).filter((u) => !taken.has(`org_node:${u.id}`));

  async function submit() {
    const next: { name?: string; members?: string } = {};
    if (name.trim() === "") next.name = t("groups.nameRequired");
    if (members.length === 0) next.members = t("groups.membersRequired");
    setErrors(next);
    setServerError(null);
    if (Object.keys(next).length > 0) return;
    setSaving(true);
    try {
      await saveMessagingGroup({
        id: group?.id ?? null,
        expected_row_version: group?.row_version ?? null,
        name: name.trim(),
        description: description.trim(),
        members: members.map((m) => ({ kind: m.kind as GroupMemberKind, id: m.id })),
      });
      pushAppToast({ title: t("groups.saved"), variant: "success" });
      onSaved();
      onOpenChange(false);
    } catch (e) {
      setServerError(messagingErrorText(e));
    } finally {
      setSaving(false);
    }
  }

  const label = "mb-f3 block text-xs font-medium text-text-secondary";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{group ? t("groups.dialogEdit") : t("groups.dialogNew")}</DialogTitle>
          <DialogDescription>{t("groups.intro")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-f13"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div>
            <label htmlFor="msg-group-name" className={label}>
              {t("groups.name")}
            </label>
            <Input
              id="msg-group-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={!!errors.name}
            />
            {errors.name ? (
              <p className="mt-f3 text-xs text-status-danger" role="alert">
                {errors.name}
              </p>
            ) : null}
          </div>
          <div>
            <label htmlFor="msg-group-description" className={label}>
              {t("groups.description")}
            </label>
            <Textarea
              id="msg-group-description"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="space-y-f8">
            <span className={label}>{t("groups.members")}</span>
            {members.length === 0 ? (
              <p className="text-sm text-text-muted">{t("groups.membersNone")}</p>
            ) : (
              <ul className="flex flex-wrap gap-f5">
                {members.map((m) => (
                  <li
                    key={recipientKey(m)}
                    className="inline-flex max-w-full items-center gap-f5 rounded-chip bg-surface-2 px-f8 py-f3 text-sm"
                  >
                    {m.kind === "user" ? (
                      <User className="size-f13 shrink-0 text-text-muted" aria-hidden />
                    ) : m.kind === "team" ? (
                      <Users className="size-f13 shrink-0 text-text-muted" aria-hidden />
                    ) : (
                      <Building2 className="size-f13 shrink-0 text-text-muted" aria-hidden />
                    )}
                    <span className="truncate">{m.label}</span>
                    <span className="shrink-0 text-xs text-text-muted">
                      {t(`groups.memberKind.${m.kind}`, { defaultValue: "" })}
                    </span>
                    <button
                      type="button"
                      aria-label={t("groups.removeMember", { name: m.label })}
                      className="text-text-muted hover:text-text-primary"
                      onClick={() =>
                        setMembers(members.filter((x) => recipientKey(x) !== recipientKey(m)))
                      }
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {errors.members ? (
              <p className="text-xs text-status-danger" role="alert">
                {errors.members}
              </p>
            ) : null}
            <RecipientPicker
              selected={[]}
              exclude={members}
              kinds={["user", "team"]}
              onChange={(added) => setMembers([...members, ...added])}
            />
            {orgUnits !== null && orgUnits.length === 0 ? (
              <p className="text-xs text-text-muted">{t("groups.orgUnitUnavailable")}</p>
            ) : (
              <Select
                value={orgPick}
                onValueChange={(v) => {
                  const unit = availableUnits.find((u) => String(u.id) === v);
                  if (unit) {
                    setMembers([
                      ...members,
                      {
                        kind: "org_node",
                        id: unit.id,
                        label: unit.label,
                        detail: null,
                        member_count: null,
                      },
                    ]);
                  }
                  setOrgPick("");
                }}
              >
                <SelectTrigger aria-label={t("groups.addOrgUnit")}>
                  <SelectValue placeholder={t("groups.addOrgUnit")} />
                </SelectTrigger>
                <SelectContent>
                  {availableUnits.map((u) => (
                    <SelectItem key={u.id} value={String(u.id)}>
                      {u.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {serverError ? (
            <p className="text-sm text-status-danger" role="alert">
              {serverError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              {t("groups.cancel")}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? t("groups.saving") : t("groups.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
