"use client";

import React, { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Role, Permissions } from "@/lib/types";
import { produce } from "immer";
import { allMenuItems, menuPermissionKey, permissionModuleLabel } from "@/lib/menu-items";
import {
  MAKER_MODULE,
  REPAYMENT_TABS,
  repaymentTabPermissions,
} from "@/lib/manual-repayment-access";

const PERMISSION_MODULES: (keyof Permissions)[] = allMenuItems
  .map(
    (item) => menuPermissionKey(item) as keyof Permissions
  )
  .concat(["providers", "products"]);
const PERMISSION_ACTIONS: (keyof Permissions[keyof Permissions])[] = [
  "create",
  "read",
  "update",
  "delete",
];

type PermissionAction = keyof Permissions[keyof Permissions];

/** One row of the matrix. A row with `tabs` is granted through the tab rows under it. */
type PermissionRow = {
  key: string;
  label: string;
  actions: PermissionAction[];
  hint?: string;
  isTab?: boolean;
  tabs?: PermissionRow[];
};

const REPAYMENT_TAB_ROWS: PermissionRow[] = REPAYMENT_TABS.map((tab) => ({ ...tab, isTab: true }));

const PERMISSION_ROWS: PermissionRow[] = PERMISSION_MODULES.flatMap((module) => {
  const key = String(module);
  const label = permissionModuleLabel(key);
  if (key !== MAKER_MODULE) return [{ key, label, actions: PERMISSION_ACTIONS }];
  return [
    { key, label, actions: [], hint: "Choose the tabs this role can open.", tabs: REPAYMENT_TAB_ROWS },
    ...REPAYMENT_TAB_ROWS,
  ];
});

const initialPermissions = PERMISSION_ROWS.reduce((acc, { key }) => {
  acc[key] = { create: false, read: false, update: false, delete: false };
  return acc;
}, {} as Permissions);

interface RoleFormProps {
  role: Role | null;
  onSave: (role: Omit<Role, "id">) => void | Promise<void>;
  onCancel: () => void;
  primaryColor?: string;
  submitLabel?: string;
  isSubmitting?: boolean;
}

export function RoleForm({
  role,
  onSave,
  onCancel,
  primaryColor = "#fdb913",
  submitLabel,
  isSubmitting = false,
}: RoleFormProps) {
  const [roleName, setRoleName] = useState("");
  const [permissions, setPermissions] =
    useState<Permissions>(initialPermissions);

  useEffect(() => {
    if (role) {
      setRoleName(role.name);
      // Deep merge existing permissions with the full structure to handle new modules
      const stored: Permissions = {
        ...role.permissions,
        ...repaymentTabPermissions(role.permissions),
      };
      const mergedPermissions = produce(initialPermissions, (draft) => {
        for (const module in stored) {
          if (draft[module]) {
            Object.assign(draft[module], stored[module]);
          }
        }
      });
      setPermissions(mergedPermissions);
    } else {
      setRoleName("");
      setPermissions(initialPermissions);
    }
  }, [role]);

  const handlePermissionChange = (
    module: keyof Permissions,
    action: keyof Permissions[keyof Permissions]
  ) => {
    setPermissions(
      produce((draft) => {
        draft[module][action] = !draft[module][action];
      })
    );
  };

  const isFullyGranted = (row: PermissionRow) =>
    (row.tabs ?? [row]).every(({ key, actions }) =>
      actions.every((action) => permissions[key]?.[action])
    );

  const handleSelectAll = (row: PermissionRow) => {
    const next = !isFullyGranted(row);
    setPermissions(
      produce((draft) => {
        for (const { key, actions } of row.tabs ?? [row]) {
          for (const action of actions) draft[key][action] = next;
        }
      })
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({ name: roleName, permissions });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="grid max-w-xl grid-cols-4 items-center gap-4">
        <Label htmlFor="roleName" className="text-right">
          Role Name
        </Label>
        <Input
          id="roleName"
          value={roleName}
          onChange={(e) => setRoleName(e.target.value)}
          className="col-span-3"
          required
        />
      </div>

      <div>
        <Label>Permissions</Label>
        <Card className="mt-2">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Module</TableHead>
                <TableHead className="text-center">Create</TableHead>
                <TableHead className="text-center">Read</TableHead>
                <TableHead className="text-center">Update</TableHead>
                <TableHead className="text-center">Delete</TableHead>
                <TableHead className="text-center">Select All</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {PERMISSION_ROWS.map((row) => (
                <TableRow key={row.key}>
                  <TableCell className={row.isTab ? "pl-10" : "font-medium"}>
                    <span className={row.isTab ? undefined : "capitalize"}>{row.label}</span>
                    {row.hint && (
                      <p className="text-xs font-normal text-muted-foreground">{row.hint}</p>
                    )}
                  </TableCell>
                  {PERMISSION_ACTIONS.map((action) => (
                    <TableCell key={action} className="text-center">
                      {row.actions.includes(action) && (
                        <Checkbox
                          aria-label={`${row.label}: ${action}`}
                          checked={permissions[row.key]?.[action] || false}
                          onCheckedChange={() => handlePermissionChange(row.key, action)}
                        />
                      )}
                    </TableCell>
                  ))}
                  <TableCell className="text-center">
                    <Checkbox
                      aria-label={`${row.label}: select all`}
                      checked={isFullyGranted(row)}
                      onCheckedChange={() => handleSelectAll(row)}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      </div>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="submit"
          style={{ backgroundColor: primaryColor }}
          className="text-white"
          disabled={isSubmitting}
        >
          {submitLabel ?? (role ? "Save Changes" : "Add Role")}
        </Button>
      </div>
    </form>
  );
}
