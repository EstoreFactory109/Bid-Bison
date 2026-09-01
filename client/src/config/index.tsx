import { Skeleton, message, notification } from "antd";
import { getNotificationApi } from "../core/notification/notificationStore";
import { MakeApiCall } from "../apis/make-api-call";
import { getAuthToken } from "../core/auth/tokenStorage";
import axios from "axios";

export const ENDPOINT = import.meta.env.VITE_API_URL || "https://api.bidbison.com/api/v1/";
export const PhotoUrl = import.meta.env.VITE_PHOTO_URL || "https://api.bidbison.com";
export const DateFormat = "MMM DD, YYYY";
export const DefaultPerPage = 10;
export const pageDropdown = [10, 25, 50, 75, 100];

export const getArrayPayload = (value) => {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.data)) return value.data;
  if (Array.isArray(value?.records)) return value.records;
  if (Array.isArray(value?.portfolios)) return value.portfolios;
  if (Array.isArray(value?.portfolio_list)) return value.portfolio_list;
  if (Array.isArray(value?.data?.records)) return value.data.records;
  if (Array.isArray(value?.data?.portfolios)) return value.data.portfolios;
  if (Array.isArray(value?.data?.portfolio_list)) return value.data.portfolio_list;
  return [];
};

export const safeJsonParse = (value, fallback = null) => {
  if (value == null) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

export const getUserId = () => {
  return safeJsonParse(localStorage.getItem("user_data"))?.id;
};

export const isNot2000SeriesYear = (date) => {
  const year = new Date(date).getFullYear();
  return year < 2000 || year > 2099;
};

export const urlDecode = (url) => {
  let newObj = {};
  url?.search
    ?.split("?")[1]
    ?.split("&")
    ?.forEach((e) => {
      const obj = e?.split("=");
      newObj = { ...newObj, [obj[0]]: decodeURIComponent(obj[1] || "") };
    });
  return newObj || {};
};

export const NumberWithCommas = (n) => {
  const num_ = parseFloat(n || 0);
  if (num_) {
    if (Number(num_) === num_ && num_ % 1 !== 0) {
      return parseFloat(String(num_))
        .toFixed(2)
        .toString()
        .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    }
    return parseInt(String(num_))
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  // `if (num_)` is falsy for both 0 and NaN, so this branch used to `return num_`
  // — leaking the NUMBER 0 (where every other input yields a string) and, worse,
  // leaking NaN for an unparseable input, which rendered as a literal "NaN" in a
  // table cell.
  //
  // "0" is the right answer for both: `parseFloat(n || 0)` already declares 0 as
  // the intended fallback for an absent value, and React renders the number 0 and
  // the string "0" identically — so this changes nothing on screen except turning
  // a broken "NaN" into "0". Callers that need to distinguish "not applicable"
  // from a real zero already check the value before calling (see the defaultBid
  // column in campaign-analytics-details/ad_group.tsx).
  return "0";
};

export const ConvertParams = (values) => {
  return Object.entries(
    Object.entries(values)
      // Drop only genuinely absent values. This used to filter on truthiness,
      // which silently dropped `0` and `false` — both legitimate filter values
      // (page 0, spend 0, enabled=false). The param never reached the API and
      // the server applied its own default instead of what the UI asked for.
      .filter(([, value]) => value !== null && value !== undefined && value !== "")
      .reduce((acc, [key, value]) => {
        acc[key] = encodeURIComponent(value as string | number | boolean);
        return acc;
      }, {})
  )
    ?.map((d, i) => {
      return `${i === 0 ? "?" : "&"}${d[0]}=${d[1] || ""}`;
    })
    ?.join("");
};

export const DisplayNotification = (
  type: string,
  title: string,
  message: string,
  placement?: string,
  _closeIcon?: unknown
) => {
  // Prefer the context-aware API (set by NotificationInit inside <AntdApp>).
  // Fall back to the static API so the function works even before the tree mounts.
  const api = getNotificationApi() ?? notification;

  const baseConfig = {
    description: message || "Something went wrong",
    placement: (placement || "topRight") as "topRight",
    showProgress: true,
    duration: 5,
  };

  api.destroy();
  setTimeout(() => {
    if (type === "error") {
      api.error({
        ...baseConfig,
        message: title || "Error",
        style: { backgroundColor: "#ef4444", borderRadius: "7px", color: "#fff" },
      });
    } else if (type === "success") {
      api.success({
        ...baseConfig,
        message: title || "Success",
        style: { backgroundColor: "#22c55e", borderRadius: "7px", color: "#fff" },
      });
    } else if (type === "warning") {
      api.warning({
        ...baseConfig,
        message: title || "Warning",
        style: { backgroundColor: "#f59e0b", borderRadius: "7px", color: "#fff" },
      });
    } else if (type === "info") {
      api.info({
        ...baseConfig,
        message: title || "Info",
        style: { backgroundColor: "#3b82f6", borderRadius: "7px", color: "#fff" },
      });
    }
  }, 500);
};

export const getTableLoading = (numberOfColumns) => {
  const numberOfRows = 10;
  const renderedRows = [...Array(numberOfRows)].map((e, i) => (
    <tr key={i}>
      {[...Array(numberOfColumns)]?.map((d, j) => {
        return (
          <td key={j}>
            <Skeleton.Button active block />
          </td>
        );
      })}
    </tr>
  ));
  return renderedRows;
};

export const timeSince = (date) => {
  const units = [
    { label: "year", seconds: 31536000 },
    { label: "month", seconds: 2592000 },
    { label: "day", seconds: 86400 },
    { label: "hour", seconds: 3600 },
    { label: "minute", seconds: 60 },
    { label: "second", seconds: 1 },
  ];

  const seconds = Math.floor((new Date().getTime() - date * 1000) / 1000);

  for (let i = 0; i < units.length; i++) {
    const interval = seconds / units[i].seconds;
    if (interval > 1) {
      // Pluralise on the ROUNDED-DOWN count, not on `interval`. The plural test
      // used to be `interval > 1`, evaluated inside a branch already guarded by
      // `interval > 1` — so it was always true and every result read "1 days ago",
      // "1 hours ago".
      const count = Math.floor(interval);
      return count + " " + units[i].label + (count > 1 ? "s" : "") + " ago";
    }
  }

  return "just now";
};

export const configMarketplaceObj = {
  A2Q3Y263D00KWC: "Amazon.com.br",
  A2EUQ1WTGCTBG2: "Amazon.ca",
  A1AM78C64UM0Y8: "Amazon.com.mx",
  ATVPDKIKX0DER: "Amazon.com",
  A2VIGQ35RCS4UG: "Amazon.ae",
  A1PA6795UKMFR9: "Amazon.de",
  A1RKKUPIHCS9HS: "Amazon.es",
  A13V1IB3VIYZZH: "Amazon.fr",
  A1F83G8C2ARO7P: "Amazon.uk",
  A21TJRUUN4KGV: "Amazon.in",
  APJ6JRA9NG5V4: "Amazon.it",
  A1805IZSGTT6HS: "Amazon.nl",
  A17E79C6D8DWNP: "Amazon.sa",
  A33AVAJ2PDY3EV: "Amazon.tr",
  A19VAU5U5O7RUS: "Amazon.sg",
  A1VC38T7YXB528: "Amazon.jp",
  AAHKV2X7AFYLW: "Amazon.cn",
};

export const downloadFile = (href, name) => {
  const link = document.createElement("a");
  link.href = `${href}${name}`;
  link.setAttribute("download", name);
  link.click();
  link.remove();
  setTimeout(() => {
    message.destroy();
  }, 2000);
};

/**
 * Pick the marketplace that matches the currently selected ads profile.
 * Falls back to marketplaceList[0] when no match is found.
 */
export const getPreferredMarketplaceId = (marketplaceList: any[]): string | null => {
  if (!marketplaceList?.length) return null;
  try {
    const acc = safeJsonParse(localStorage.getItem("selected_account"));
    const preferred = acc?.marketplace_id as string | undefined;
    if (preferred && marketplaceList.some((m: any) => m.marketplace_id === preferred)) {
      return preferred;
    }
  } catch { /* ignore */ }
  return marketplaceList[0]?.marketplace_id ?? null;
};

export const GetMarketplaceDropdown = async () => {
  try {
    const response = await MakeApiCall(
      "marketplaces/get-marketplace-by-credential?credential_type=Advertising-API",
      "get",
      null,
      true
    );

    if (response?.status) {
      return {
        marketplace_list: (response?.data as any)?.marketplace_list,
        currency_list: (response?.data as any)?.currency_symbols,
      };
    } else {
      DisplayNotification(
        "error",
        "Error",
        response?.message || "Unknown error occurred"
      );
      return null;
    }
  } catch (error) {
    DisplayNotification(
      "error",
      "Error",
      error instanceof Error ? error.message : "An error occurred while fetching data"
    );
    return null;
  }
};

export const GetMarketplaceList = (marketplaceList) =>
  marketplaceList.map((d, i) => {
    return {
      label: (
        <>
          <img
            src={`/assets/media/domainImage/${d?.marketplace_id}.png`}
            style={{ height: "20px" }}
            loading="lazy"
            className="me-3"
            onError={(e) => {
              (e.target as HTMLImageElement).src = "/assets/media/domainImage/red-flag.png";
            }}
          />
          {d?.marketplace}({d?.sales_channel})
        </>
      ),
      value: d?.marketplace_id,
    };
  });

export const DownloadCsvUsingApi = (url: string, filename: string) => {
  const { token } = getAuthToken();
  axios({
    url,
    method: "GET",
    responseType: "blob",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
    .then((response) => {
      const blob: Blob = response.data;
      if (blob.type.startsWith("text/csv")) {
        const fileURL = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = fileURL;
        link.download = `${filename}.csv`;
        message.destroy();
        message.success("File downloaded successfully");
        link.click();
        URL.revokeObjectURL(fileURL);
      } else {
        blob.text().then((text) => {
          try {
            const parsed = JSON.parse(text);
            message.destroy();
            message.error(parsed?.message || "Export failed");
          } catch {
            message.destroy();
            message.error("Export failed");
          }
        });
      }
    })
    .catch(() => {
      message.destroy();
      message.error("Error downloading file");
    });
};

export const DownloadFileUsingApi = (url: string, filename: string) => {
  const { token } = getAuthToken();
  axios({
    url,
    method: "GET",
    responseType: "blob",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
    .then((response) => {
      const blob = response.data;
      if (validateBlobFile(blob)) {
        const fileURL = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = fileURL;
        link.download = `${filename}.xlsx`;
        message.destroy();
        message.success("File downloaded successfully");
        link.click();
        URL.revokeObjectURL(fileURL);
      } else {
        message.destroy();
        handleBlobError(blob);
      }
    })
    .catch(() => {
      message.destroy();
      message.error("Error in file");
    });
};

function validateBlobFile(blob) {
  return (
    blob.type ===
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
}

const handleBlobError = async (blob) => {
  try {
    const newBlob = await blob.text();
    message.destroy();
    message.error(newBlob.split(".")?.[0]);
  } catch {
    return "Invalid File";
  }
};

export const metrics_filter = {
  attributes_dd_data: {
    total_acos: "Total ACOS",
    clicks: "Clicks",
    impressions: "Impressions",
    spend: "Cost",
    sales: "Total Sales",
    RoAS: "RoAS",
    RoAS_per: "RoAS %",
    ACoS: "ACoS",
    unit_ordered: "Orders",
    SPC: "SPC",
    CPC: "CPC",
    CVR: "Conversion Rate",
    CPM: "CPM",
    SPM: "SPM",
    CTR: "CTR",
    sales14d: "Attributed Sales (14 Day)",
    ad_sales_percentage: "Ad Sales Percentage",
  },
  operators_dd_data: {
    ">=": ">=",
    "<=": "<=",
    ">": ">",
    "<": "<",
    "==": "=",
  },
};
