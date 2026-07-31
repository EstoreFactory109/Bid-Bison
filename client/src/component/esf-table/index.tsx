import React from "react";
import { Table, ConfigProvider } from "antd";
import { useTheme } from "../../app/theme/ThemeContext";

const EsfTable = (props) => {
  const { mode } = useTheme();
  const fillAlter = mode === "dark" ? "#151922" : "#F2F4F7";
  const {
    columns,
    fixed,
    dataSource,
    rowKey,
    loading,
    pagination,
    scrollX,
    scrollY,
    isCheckBoxRow,
    rowSelection,

    sortFilters = "",
    setSortFilters = () => {},
    setSortOrderColumns = () => {},
    onSortChange,
    ...rest
  } = props;
  const ellipsis = false;

  const PropsFilter = (d) => {
    if (d?.localSort) {
      return {
        sorter: (a, b) => {
          return typeof a?.[d?.dataIndex] === "string"
            ? (a?.[d?.dataIndex] || "")?.localeCompare(b?.[d?.dataIndex] || "")
            : parseFloat(a?.[d?.dataIndex] || 0) -
                parseFloat(b?.[d?.dataIndex] || 0);
        },
      };
    }
    const activeSortCol = sortFilters?.replace(/^-/, "") ?? "";
    return {
      sortOrder:
        activeSortCol && activeSortCol === d.dataIndex
          ? sortFilters?.startsWith("-")
            ? "ascend"
            : "descend"
          : undefined,
      sorter: () => {},
    };
  };

  const handleChange = (pagination, __, sorter, e) => {
    const { order, column } = sorter;
    const { current, pageSize } = pagination;

    try {
      if (!column?.localSort) {
        const sort = order
          ? `${order === "ascend" ? "-" : ""}${column?.dataIndex}`
          : "";
        setSortFilters(sort);
        setSortOrderColumns(column?.dataIndex);
        onSortChange(
          sort,
          e?.action === "sort" ? 1 : current,
          pageSize,
          column?.dataIndex
        );
      }
    } catch (error) {
      console.log(error, "error");
    }
  };

  const columns_ = columns?.map((d) => {
    if (Object.hasOwn(d, "dataIndex") && (d?.sortOn || d?.localSort)) {
      return {
        ...d,
        ...PropsFilter(d),
      };
    }
    return d;
  });

  return (
    <ConfigProvider
      theme={{
        token: {
          colorFillAlter: fillAlter,
        },
      }}
    >
      <Table
        fixed={fixed}
        dataSource={(Array.isArray(dataSource) ? dataSource : []).map((d, i) => ({ ...d, key: i }))}
        rowKey={rowKey}
        loading={loading}
        pagination={pagination}
        ellipsis={false}
        scrollableTarget="tableContainer"
        rowSelection={
          isCheckBoxRow
            ? {
                type: "checkbox",
                ...rowSelection,
              }
            : ""
        }
        onChange={handleChange}
        {...rest}
        columns={columns_}
      />
    </ConfigProvider>
  );
};

export default EsfTable;
