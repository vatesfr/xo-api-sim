import type {
  Xapi,
  XoHost,
  XoRecord,
  XoVmTemplate,
  Branded,
} from "@vates/types";

export type XoResourceType =
  | Extract<XoRecord, { type: string }>["type"]
  | "task"
  | "user"
  | "group"
  | "schedule"
  | "server"
  | "proxy"
  | "gui-route"
  | "restore-log"
  | "backup-repository"
  | "backup-log"
  | "backup-job"
  | "backup-archive"
  | "alarm"
  | "acl-role"
  | "acl-privilege";

export type {
  Branded,
  HOST_POWER_STATE,
  VM_POWER_STATE,
  XoAlarm,
  XoAuthenticationToken,
  XoGpuGroup,
  XoGroup,
  XoHost,
  XoMessage,
  XoNetwork,
  XoPbd,
  XoPci,
  XoPgpu,
  XoPif,
  XoPool,
  XoProxy,
  XoSchedule,
  XoServer,
  XoSr,
  XoTask,
  XoUser,
  XoVbd,
  XoVdi,
  XoVdiSnapshot,
  XoVif,
  XoVm,
  XoVmController,
  XoVmSnapshot,
  XoVmTemplate,
  VDI_TYPE,
} from "@vates/types";

// Mirrored from `XoUser['preferences']` of @vates/types on the
// mra-rest-otp branch (vatesfr/xen-orchestra#10848).
export type UserPreferences = {
  defaultHomeFilters?: { [type: string]: string };
  filters?: { [type: string]: { [name: string]: string } };
  sshKeys?: { key: string; title: string }[];
  xsCredentials?: { apikey: string; username: string };
  otp?: string;
};

// Mirrored from `createUser` in @xen-orchestra/rest-api/src/users/user.controller.mts
export type CreateUserBody = {
  firstname?: string;
  lastname?: string;
  name: string;
  password: string;
  permission?: "none" | "admin";
  username?: string;
};

// Mirrored from @xen-orchestra/rest-api/src/users/user.type.mts
export type UpdateUserBody = {
  firstname?: string;
  lastname?: string;
  name?: string;
  password?: string;
  permission?: "none" | "admin";
  preferences?: Omit<UserPreferences, "otp">;
  username?: string;
};

// Mirrored from @xen-orchestra/rest-api/src/users/user.controller.mts
export type CreateAuthTokenBody = {
  description?: string;
  client?: { id: string };
  expiresIn?: string | number;
};

type CreateVdiParams = Parameters<Xapi["VDI_create"]>;
export type CreateVdiBody = Omit<CreateVdiParams[0], "SR" | "other_config"> & {
  srId: Branded<"SR">;
  other_config?: { [key: string]: string };
} & CreateVdiParams[1];

// VIF types
export interface CreateVifParams {
  device: string;
  network: string;
  VM: string;
  MAC?: string;
  MTU?: number;
  other_config?: Record<string, string>;
}

export type CreateVifBody = CreateVifParams;

// VBD types (mirrored from @xen-orchestra/rest-api/src/vbds/vbd.controller.mts)
export type CreateVbdBody = {
  VM: Branded<"VM">;
  VDI: Branded<"VDI">;
  bootable?: boolean;
  mode?: "RW" | "RO";
  empty?: boolean;
  type?: "System" | "User" | "CD" | "DVD" | "Other";
  other_config?: Record<string, string>;
  qos_algorithm_type?: string;
  qos_algorithm_id?: string;
  MTU?: number;
};

// VM types (mirrored from @xen-orchestra/rest-api/src/pools/pool.type.mts)
type CreateVmParams = Parameters<Xapi["createVm"]>[1];

type CreateVmAfterCreateParams = {
  cloud_config?: string;
  network_config?: string;
  boot?: boolean;
  destroy_cloud_config_vdi?: boolean;
  createVtpm?: boolean;
};

export type CreateVmBody = Omit<
  CreateVmParams,
  "nameLabel" | "existingVdis" | "vdis" | "affinityHost" | "installRepository"
> & {
  template: XoVmTemplate["uuid"];
  affinity?: XoHost["id"];
  vdis?: (
    | {
        name_label: string;
        size: number;
        sr?: string;
        name_description?: string;
      }
    | {
        userdevice: string;
        name_label?: string;
        size?: number;
        sr?: string;
        name_description?: string;
      }
    | {
        destroy: true;
        userdervice: string;
      }
  )[];
  install?:
    | {
        method: "cdrom";
        repository: string;
      }
    | {
        method: "network";
        repository: "";
      };
} & CreateVmAfterCreateParams;

export type CreateNetworkBody = {
  name: string;
  description?: string;
  mtu?: number;
  nbd?: boolean;
  pif: Branded<"PIF">;
  vlan: number;
};

export type CreateInternalNetworkBody = {
  name: string;
  description?: string;
  mtu?: number;
  nbd?: boolean;
};

export type CreateBondedNetworkBody = {
  name: string;
  description?: string;
  mtu?: number;
  nbd?: boolean;
  pifIds: Branded<"PIF">[];
  bondMode:
    | "lacp"
    | "active-backup"
    | "balance-xor"
    | "broadcast"
    | "round-robin";
};
