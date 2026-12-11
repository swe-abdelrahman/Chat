import { AnimatePresence, motion } from 'motion/react';
import { BellRing, Users, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { Avatar } from './Avatar';

export function MessageAlertBanner() {
  const alerts = useAppStore((s) => s.headsUpAlerts);
  const dismissHeadsUpAlert = useAppStore((s) => s.dismissHeadsUpAlert);
  const setActiveConversationId = useAppStore((s) => s.setActiveConversationId);
  const setActiveMode = useAppStore((s) => s.setActiveMode);

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[95] flex flex-col items-center gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <AnimatePresence>
        {alerts.map((alert) => (
          <motion.div
            key={alert.id}
            initial={{ opacity: 0, y: -88, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -76, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 420, damping: 30 }}
            drag="y"
            dragConstraints={{ top: -90, bottom: 0 }}
            dragElastic={0.25}
            onDragEnd={(_, info) => {
              if (info.offset.y < -28 || info.velocity.y < -250) {
                dismissHeadsUpAlert(alert.id);
              }
            }}
            onClick={() => {
              if (alert.conversationId) {
                setActiveMode('chat');
                setActiveConversationId(alert.conversationId);
              }
              dismissHeadsUpAlert(alert.id);
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                if (alert.conversationId) {
                  setActiveMode('chat');
                  setActiveConversationId(alert.conversationId);
                }
                dismissHeadsUpAlert(alert.id);
              }
            }}
            className="pointer-events-auto flex w-full max-w-md cursor-pointer items-center gap-3 overflow-hidden rounded-2xl border border-blue-200/80 bg-white/95 p-3 shadow-2xl ring-1 ring-black/5 backdrop-blur-md dark:border-blue-500/30 dark:bg-[#141C2A]/95 dark:ring-white/10"
          >
            {alert.isGroup ? (
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-sm">
                <Users className="h-5 w-5" />
              </div>
            ) : alert.avatarUrl !== undefined ? (
              <Avatar src={alert.avatarUrl} name={alert.title} size="md" isOnline />
            ) : (
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-blue-600 text-white shadow-sm">
                <BellRing className="h-5 w-5" />
              </div>
            )}

            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-display text-sm font-bold text-slate-900 dark:text-slate-100">
                  {alert.title}
                </span>
                <span className="shrink-0 text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                  Now
                </span>
              </div>
              <p className="mt-0.5 line-clamp-2 text-xs leading-snug text-slate-600 dark:text-slate-300">
                {alert.body}
              </p>
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                dismissHeadsUpAlert(alert.id);
              }}
              aria-label="Close alert"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
