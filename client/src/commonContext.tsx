import React, { useState, createContext } from "react";

// ── Context shape ──────────────────────────────────────────────────────────
export interface GlobalCommonData {
  window_: Window & typeof globalThis;
  user_data: string | null;
  user_type: string | number | null;
  isAdmin: string | number | null;
  primary_marketplace: string | null;
  admin_data: string | null;
  selected_sub_user: string | null;
  // JSON string: { profile_id, account_name, credential_type, marketplace_id } | null
  selected_account: string | null;
}

export interface GlobalUserList {
  user_list: string | null;
}

export interface GlobalContextValue {
  data: GlobalCommonData;
  updateCommonGlobalVal: (rest: Partial<GlobalCommonData>) => void;
  user_list: GlobalUserList;
  updateCommonUserListVal: (rest: Partial<GlobalUserList>) => void;
}

// Provide null as default — consumers should always be wrapped in the provider
// export const GlobalSpinnerContext = createContext<GlobalContextValue | null>(null);
export const GlobalContext = createContext<GlobalContextValue | null>(null);

const GlobalCommonContextProvider = (props) => {
  const [commonGlobalVal, setCommonGlobalVal] = useState<GlobalCommonData>({
    window_: window,
    user_data: localStorage.getItem("user_data"),
    user_type: localStorage.getItem("user_type"),
    isAdmin: localStorage.getItem("isAdmin"),
    primary_marketplace: localStorage.getItem("primary_marketplace"),
    admin_data: localStorage.getItem("admin_data"),
    selected_sub_user: localStorage.getItem("selected_sub_user"),
    selected_account: localStorage.getItem("selected_account"),
    // module_list: localStorage.getItem("module_list")
    //   ? JSON.parse(localStorage.getItem("module_list"))
    //   : [],
  });
  const [sub_user_list, set_sub_user_list] = useState<GlobalUserList>({
    user_list: localStorage.getItem("sub_user_list"),
  });

  return (
    <GlobalContext.Provider
      value={{
        data: commonGlobalVal,
        updateCommonGlobalVal: (rest) => {
          setCommonGlobalVal({ ...commonGlobalVal, ...rest });
        },

        user_list: sub_user_list,
        updateCommonUserListVal: (rest) => {
          set_sub_user_list({ ...sub_user_list, ...rest });
        },
      }}
    >
      {props.children}
    </GlobalContext.Provider>
  );
};

export default GlobalCommonContextProvider;
