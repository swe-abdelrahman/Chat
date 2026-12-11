import { motion } from 'motion/react';
import { MessageCircle, ShieldCheck } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export function AdminLoginChoiceModal() {
  const open = useAppStore((s) => s.postLoginChoicePending);
  const user = useAppStore((s) => s.user);
  const isAdmin = useAppStore((s) => s.isAdmin);
  const dismiss = useAppStore((s) => s.dismissPostLoginChoice);

  if (!open || !user || !isAdmin) return null;

  return (
    <div className="fixed inset-0 z-[95] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18 }}
        className="w-full max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-[#141A24]"
      >
        <div className="space-y-1">
          <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
            Administrator Access
          </p>
          <h2 className="font-display text-xl font-bold text-slate-900 dark:text-slate-100">
            Welcome back, {user.displayName}
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Choose where you want to start this session. You can switch workspaces anytime.
          </p>
        </div>

        <div className="mt-6 space-y-3">
          <button
            type="button"
            onClick={() => dismiss('chat')}
            className="flex min-h-[56px] w-full items-center gap-4 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-left transition-colors hover:border-blue-500 hover:bg-blue-50/50 dark:border-slate-800 dark:bg-[#0B0E14] dark:hover:border-blue-500 dark:hover:bg-blue-950/20"
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600 text-white">
              <MessageCircle className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Continue using INBOX as a user
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Open your personal conversations and direct messages
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => dismiss('admin')}
            className="flex min-h-[56px] w-full items-center gap-4 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-left transition-colors hover:border-slate-900 hover:bg-slate-100 dark:border-slate-800 dark:bg-[#0B0E14] dark:hover:border-slate-500 dark:hover:bg-slate-800/60"
          >
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Open the Admin Dashboard
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Manage users, conversations, archives, reports, and audit logs
              </div>
            </div>
          </button>
        </div>
      </motion.div>
    </div>
  );
}
