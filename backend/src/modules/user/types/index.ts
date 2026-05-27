export type UserRole = 'user' | 'seller' | 'organization' | 'admin';

export interface PaginationMeta {
  current_page: number;
  per_page: number;
  total: number;
  total_pages: number;
}

export interface PaginatedData<T> {
  records: T[];
  pagination: PaginationMeta;
}

export interface CreateUserInput {
  name: string;
  email: string;
  password: string;
  contact_no?: string;
  user_type?: string;
  seller_name?: string;
  company_name?: string;
  seller_id?: string;
}

export interface UpdateUserInput {
  name?: string;
  contact_no?: string;
  user_type?: string;
  seller_name?: string;
  company_name?: string;
  seller_id?: string;
}
