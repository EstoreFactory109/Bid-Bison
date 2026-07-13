import { Skeleton, Table } from "antd";

interface TableSkeletonProps {
  columns: any[];
  rowCount?: number;
}

const TableSkeleton = ({ columns, rowCount = 10 }: TableSkeletonProps) => {
  const skeletonColumns = columns.map((col: any, idx: number) => ({
    ...col,
    key: col.key ?? col.dataIndex ?? `col-${idx}`,
    render: () => (
      <Skeleton.Input
        active
        size="small"
        style={{
          width: typeof col.width === "number" ? Math.min(col.width - 20, 130) : "75%",
          minWidth: 40,
          borderRadius: 4,
          height: 16,
        }}
      />
    ),
  }));

  const rows = Array.from({ length: rowCount }, (_, i) => ({ key: `skeleton-row-${i}` }));

  return (
    <Table
      columns={skeletonColumns}
      dataSource={rows}
      pagination={false}
      rowKey="key"
    />
  );
};

export default TableSkeleton;
