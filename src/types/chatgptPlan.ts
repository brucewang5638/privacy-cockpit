/** Public summaries deliberately contain no access or refresh tokens. */
export interface ChatGptPlanAuthorization {
  id: string;
  label: string;
  email?: string | null;
  subject: string;
  client_id?: string;
  source_account_id?: string | null;
  source_binding_valid?: boolean;
  source_binding_error?: string | null;
  connected: boolean;
  needs_reauth: boolean;
  verified_at?: number | null;
  verified_model?: string | null;
  last_checked_at?: number | null;
  check_error?: string | null;
  last_service_mode?: 'codex' | 'official' | null;
  expires_at?: number | null;
  created_at: number;
  updated_at: number;
}
export interface ChatGptPlanAccount extends ChatGptPlanAuthorization { in_service: boolean }
