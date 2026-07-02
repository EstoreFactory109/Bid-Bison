import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Modal } from "react-bootstrap";
import { Alert, Input, Table, Tooltip, message } from "antd";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DefaultPerPage } from "../../../../config";
import Pagination from "../../../../component/esf-table/lib/pagination";
import NoData from "../../../../component/no-data";
import { AdListWrapper } from "./adList-style";

const marketplaceObj: Record<string, string> = {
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

type AdProfileRow = {
  key: number;
  profileId?: string;
  countryCode?: string;
  accountInfo?: {
    name?: string;
    marketplaceStringId?: string;
  };
};

const buildColumns = (connectedByMarketplace: Record<string, string>) => [
  {
    title: "Seller Name",
    render: (_: unknown, record: AdProfileRow) => (
      <span>{record?.accountInfo?.name || "-"}</span>
    ),
  },
  {
    title: "Region",
    render: (_: unknown, record: AdProfileRow) => (
      <span>{record?.countryCode || "-"}</span>
    ),
  },
  {
    title: "Marketplace",
    render: (_: unknown, record: AdProfileRow) => (
      <span>
        {marketplaceObj[record?.accountInfo?.marketplaceStringId || ""] || "-"}
      </span>
    ),
  },
  {
    title: "",
    width: 32,
    render: (_: unknown, record: AdProfileRow) => {
      const mktId = record?.accountInfo?.marketplaceStringId ?? "";
      const connectedProfileId = connectedByMarketplace[mktId];
      const isTaken = !!connectedProfileId && connectedProfileId !== record.profileId;
      if (!isTaken) return null;
      return (
        <Tooltip title="This marketplace already has a connected profile">
          <i className="ki-outline ki-information-5 text-warning fs-4" />
        </Tooltip>
      );
    },
  },
];

export default function AdList(props: {
  show: boolean;
  onHide: () => void;
  data: AdProfileRow[];
  advertisingList?: { profile_id?: string; marketplace_id?: string }[];
  getList: (type: string) => void;
}) {
  const { show, onHide, data, advertisingList, getList } = props;

  // Map: marketplaceStringId → already-connected profileId
  const connectedByMarketplace = useMemo(() => {
    const map: Record<string, string> = {};
    (advertisingList ?? []).forEach((item) => {
      if (item.marketplace_id && item.profile_id) {
        map[item.marketplace_id] = item.profile_id;
      }
    });
    return map;
  }, [advertisingList]);

  const [selectedKeys, setSelectedKeys] = useState<React.Key[]>([]);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(DefaultPerPage);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scrollToTop = useCallback(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, []);

  useEffect(() => {
    if (!show) return;
    setSelectedKeys([]);
    if (!advertisingList?.length) return;
    const preselected: React.Key[] = [];
    for (const e of advertisingList) {
      const match = data.find((d) => d.profileId === e.profile_id);
      if (match) {
        preselected.push(match.key);
        break;
      }
    }
    setSelectedKeys(preselected);
  }, [show, advertisingList, data]);

  useEffect(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 400);
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch]);

  const normalizedSearch = useMemo(
    () => debouncedSearch.toLowerCase(),
    [debouncedSearch]
  );

  const filteredRows = useMemo(() => {
    const rows = Array.isArray(data) ? data : [];
    if (!normalizedSearch) return rows;
    return rows.filter((row) => {
      const seller = String(row?.accountInfo?.name || "").toLowerCase();
      const region = String(row?.countryCode || "").toLowerCase();
      const marketplace = String(
        marketplaceObj[row?.accountInfo?.marketplaceStringId || ""] || ""
      ).toLowerCase();
      const profileId = String(row?.profileId || "").toLowerCase();
      return (
        seller.includes(normalizedSearch) ||
        region.includes(normalizedSearch) ||
        marketplace.includes(normalizedSearch) ||
        profileId.includes(normalizedSearch)
      );
    });
  }, [data, normalizedSearch]);

  const totalCount = filteredRows.length;

  const paginatedRows = useMemo(() => {
    const start = (page - 1) * perPage;
    return filteredRows.slice(start, start + perPage);
  }, [filteredRows, page, perPage]);

  const rowSelection = {
    type: 'radio' as const,
    selectedRowKeys: selectedKeys,
    onChange: (keys: React.Key[]) => setSelectedKeys(keys.slice(0, 1)),
    getCheckboxProps: (record: AdProfileRow) => {
      const mktId = record?.accountInfo?.marketplaceStringId ?? "";
      const connectedProfileId = connectedByMarketplace[mktId];
      const isTaken = !!connectedProfileId && connectedProfileId !== record.profileId;
      return { disabled: isTaken };
    },
  };

  const onPageNo = useCallback(
    (nextPage: number) => {
      setPage(nextPage);
      scrollToTop();
    },
    [scrollToTop]
  );

  const onPerPage = useCallback(
    (nextPerPage: number) => {
      setPerPage(nextPerPage);
      setPage(1);
      scrollToTop();
    },
    [scrollToTop]
  );

  const SaveADCredentials = async (payload: { ad_profile_ids: string[] }) => {
    const response = await MakeApiCall(
      `user-credential/save-ad-profile`,
      "post",
      payload,
      true
    );
    if (response?.status) {
      message.destroy();
      message.success(response?.message);
      getList("Advertising-API");
      onHide();
    } else {
      message.destroy();
      message.error(response?.message);
    }
  };

  const submit = (value: { ad_profile_ids: string[] }) => {
    if (value.ad_profile_ids.length !== 1) {
      message.error('Please select exactly one advertising profile.');
      return;
    }
    const selectedRow = data.find((row) => row.profileId === value.ad_profile_ids[0]);
    const mktId = selectedRow?.accountInfo?.marketplaceStringId ?? "";
    if (mktId && connectedByMarketplace[mktId] && connectedByMarketplace[mktId] !== value.ad_profile_ids[0]) {
      message.error('This marketplace already has a connected advertising profile.');
      return;
    }
    message.destroy();
    message.loading("Loading...", 0);
    SaveADCredentials(value);
  };

  return (
    <Modal show={show} onHide={onHide} size="xl" centered backdrop="static">
      <Modal.Header closeButton>
        <Modal.Title className="text-gray-900">Advertising Profile Data</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <AdListWrapper>
          <div className="ad-list-toolbar">
            <Input
              style={{ width: "100%", maxWidth: 360 }}
              prefix={
                <i className="ki-outline ki-magnifier text-gray-800 fs-1" />
              }
              className="form-control form-control-solid manage-user-search ad-list-search"
              placeholder="Search seller, region, marketplace, profile id…"
              size="large"
              allowClear
              value={searchInput}
              onChange={(e) => {
                setSearchInput((e.target.value || "").replace(/\s+/g, " "));
              }}
              onPressEnter={() => {
                if (searchDebounceRef.current)
                  clearTimeout(searchDebounceRef.current);
                const entered = searchInput.trim();
                setDebouncedSearch(entered);
                setPage(1);
                scrollToTop();
              }}
            />
          </div>

          <div className="ad-list-mainbox">
            <div className="ad-list-scroll-area" ref={scrollRef}>
              {paginatedRows.length > 0 ? (
                <Table<AdProfileRow>
                  rowSelection={rowSelection}
                  columns={buildColumns(connectedByMarketplace)}
                  dataSource={paginatedRows}
                  pagination={false}
                  rowKey="key"
                  scroll={{ x: "max-content" }}
                  className="ad-list-table"
                  locale={{ emptyText: <NoData type="new" /> }}
                />
              ) : (
                <div className="py-8">
                  <NoData type="new" />
                </div>
              )}
            </div>

            <div className="ad-list-pagination-sticky">
              <Pagination
                loading={false}
                pageSize={perPage}
                page={page}
                totalPage={totalCount}
                onPerPage={onPerPage}
                onPageNo={onPageNo}
              />
            </div>
          </div>
        </AdListWrapper>
      </Modal.Body>
      <Modal.Footer className="flex-column align-items-stretch gap-3">
        <Alert
          type="warning"
          showIcon
          message="Select one profile only — each marketplace can have a single connected advertising profile."
          style={{ textAlign: "left", fontSize: 12 }}
        />
        <div className="d-flex justify-content-end gap-2">
        <button type="button" className="btn btn-light fs-7" onClick={onHide}>
          Close
        </button>
        <button
          disabled={selectedKeys.length === 0}
          onClick={() => {
            if (selectedKeys.length !== 0) {
              const profileIds = data
                .filter((row) => selectedKeys.includes(row.key))
                .map((row) => row.profileId)
                .filter(Boolean) as string[];
              submit({ ad_profile_ids: profileIds });
            }
          }}
          type="button"
          className="btn btn-primary fs-7 px-7"
        >
          Save
        </button>
        </div>
      </Modal.Footer>
    </Modal>
  );
}
