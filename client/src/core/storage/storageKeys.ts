export const STORAGE_KEYS = {
  USER_TYPE: "user_type",
  TOKEN: "token",
  TOKEN_TYPE: "token_type",
  SUB_USER_TOKEN: "sub_user_token",
  TEMP_USER_TOKEN: "temp_user_token",
  USER_DATA: "user_data",
  IS_ADMIN: "isAdmin",
  PRIMARY_MARKETPLACE: "primary_marketplace",
  ADMIN_DATA: "admin_data",
  SELECTED_SUB_USER: "selected_sub_user",
  SUB_USER_LIST: "sub_user_list",
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];
