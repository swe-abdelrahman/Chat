import { useEffect, useState, type FormEvent } from 'react';
import { motion } from 'motion/react';
import { ArrowRight, Check, Eye, EyeOff, LogOut, MailCheck, Moon, Sun } from 'lucide-react';
import { checkIsAdmin, inboxApi } from '../lib/api';
import { auth } from '../lib/firebase';
import { useAppStore } from '../store/useAppStore';
import { PWAInstallButton } from './PWAInstallButton';

type AuthMode = 'login' | 'register' | 'forgot';

const AVATAR_PRESETS = [
  '/src/assets/images/avatar_preset_one_1796952563343.jpg',
  '/src/assets/images/avatar_preset_two_1796952562918.jpg',
  '/src/assets/images/avatar_preset_three_1796952563607.jpg',
];

export function AuthScreen() {
  const needsOnboarding = useAppStore((s) => s.needsOnboarding);
  const pendingGoogleUser = useAppStore((s) => s.pendingGoogleUser);
  const setSession = useAppStore((s) => s.setSession);
  const clearSession = useAppStore((s) => s.clearSession);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const addToast = useAppStore((s) => s.addToast);

  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [selectedAvatar, setSelectedAvatar] = useState<string | null>(null);
  const [resetSent, setResetSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (pendingGoogleUser) {
      setDisplayName(pendingGoogleUser.suggestedDisplayName || '');
      const suggestedUser = (pendingGoogleUser.email.split('@')[0] || 'user')
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '')
        .slice(0, 20);
      setUsername(suggestedUser.length >= 3 ? suggestedUser : '');
      setSelectedAvatar(pendingGoogleUser.photoUrl || null);
    }
  }, [pendingGoogleUser]);

  useEffect(() => {
    void inboxApi.checkGoogleRedirectError().then((err) => {
      if (!err) return;
      const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as any).code) : '';
      if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        setError(`Domain "${host}" is not authorized in Firebase Authentication yet.`);
      } else if (code !== 'auth/popup-closed-by-user') {
        setError(err instanceof Error ? err.message : 'Unable to complete Google sign-in');
      }
    });
  }, []);

  const switchMode = (nextMode: AuthMode) => {
    setError(null);
    setResetSent(false);
    setMode(nextMode);
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setLoading(true);
    try {
      await inboxApi.signInWithGoogle();
    } catch (err: any) {
      const code = err?.code || '';
      const isTopWindow = typeof window !== 'undefined' && window.self === window.top;
      if (
        isTopWindow &&
        (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment')
      ) {
        try {
          await inboxApi.signInWithGoogleRedirect();
          return;
        } catch (redirectErr: any) {
          setError(redirectErr instanceof Error ? redirectErr.message : 'Unable to sign in with Google');
          return;
        }
      }

      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Sign-in popup was closed before completing.');
      } else if (code === 'auth/popup-blocked') {
        setError('Sign-in popup was blocked by the browser. Please allow popups and try again.');
      } else if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        setError(`Domain "${host}" is not authorized in Firebase Authentication yet.`);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to sign in with Google');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleEmailAuthSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const res = await inboxApi.loginWithEmail(email, password);
        setSession({
          user: res.user,
          isAdmin: res.isAdmin,
          promptAdminChoice: res.isAdmin,
        });
      } else if (mode === 'register') {
        const res = await inboxApi.registerWithEmail({
          email,
          username,
          displayName,
          password,
          confirmPassword,
          avatarUrl: selectedAvatar,
        });
        setSession({
          user: res.user,
          isAdmin: res.isAdmin,
          promptAdminChoice: res.isAdmin,
        });
        addToast({ title: 'Welcome to INBOX', variant: 'success' });
      } else if (mode === 'forgot') {
        await inboxApi.sendPasswordReset(email);
        setResetSent(true);
        addToast({ title: 'Password reset link sent to your email', variant: 'success' });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const handleCompleteOnboarding = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const profile = await inboxApi.completeGoogleOnboarding(username, displayName, selectedAvatar);
      const fbUser = auth.currentUser;
      const isAdmin = fbUser ? await checkIsAdmin(fbUser) : false;
      setSession({
        user: profile,
        isAdmin,
        promptAdminChoice: isAdmin,
      });
      addToast({ title: 'Welcome to INBOX', variant: 'success' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to finish profile setup');
    } finally {
      setLoading(false);
    }
  };

  const handleSwitchAccount = async () => {
    setError(null);
    try {
      await inboxApi.logout();
    } catch {
      // ignore
    }
    clearSession();
  };

  const activeKey = needsOnboarding ? 'onboarding' : mode;

  return (
    <div className="min-h-dvh bg-white text-slate-900 dark:bg-[#0B0E14] dark:text-slate-100">
      <div className="mx-auto grid min-h-dvh max-w-6xl lg:grid-cols-12">
        {/* Left Visual Column (Desktop) */}
        <div className="relative hidden overflow-hidden border-r border-slate-200 bg-[#F7F8FA] p-10 dark:border-slate-800/80 dark:bg-[#10151E] lg:col-span-6 lg:flex lg:flex-col lg:justify-between">
          <div className="flex items-center justify-between">
            <span className="font-display text-xl font-bold tracking-tight">INBOX</span>
          </div>

          <div className="my-auto space-y-8">
            <div className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-sm dark:border-slate-800 dark:bg-[#141A24]">
              <img
                src="/src/assets/images/inbox_brand_backdrop_1796952562604.jpg"
                alt="INBOX architectural glass and slate visual"
                referrerPolicy="no-referrer"
                className="aspect-[4/3] w-full object-cover"
              />
            </div>
            <div className="max-w-md space-y-3">
              <h1 className="font-display text-3xl font-bold tracking-tight text-balance">
                Direct messaging built for speed and clarity.
              </h1>
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                Real-time one-to-one conversations, View Once photos and videos, read receipts, and instant delivery across desktop and mobile.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
            <span>Real-time sync</span>
            <span aria-hidden="true">·</span>
            <span>View Once media</span>
            <span aria-hidden="true">·</span>
            <span>Instant search</span>
          </div>
        </div>

        {/* Right Form Column */}
        <div className="flex flex-col justify-between px-5 py-6 sm:px-10 lg:col-span-6 lg:px-16 lg:py-10">
          <div className="flex items-center justify-between">
            <span className="font-display text-xl font-bold tracking-tight lg:hidden">INBOX</span>
            <div className="ml-auto flex items-center gap-2">
              <PWAInstallButton variant="compact" />
              <button
                type="button"
                onClick={toggleTheme}
                aria-label="Toggle color theme"
                className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <motion.div
            key={activeKey}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18 }}
            className="mx-auto my-8 w-full max-w-sm"
          >
            {!needsOnboarding ? (
              <div>
                <h2 className="font-display text-2xl font-bold tracking-tight">
                  {mode === 'login' && 'Sign in to INBOX'}
                  {mode === 'register' && 'Create your account'}
                  {mode === 'forgot' && 'Reset your password'}
                </h2>
                <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
                  {mode === 'login' && 'Sign in with your @username or email and password, or continue with Google.'}
                  {mode === 'register' && 'Pick a unique username and display name to start messaging.'}
                  {mode === 'forgot' && 'Enter your account email and we will send a reset link.'}
                </p>

                {mode !== 'forgot' && (
                  <div className="mt-6">
                    <button
                      type="button"
                      onClick={handleGoogleLogin}
                      disabled={loading}
                      className="flex min-h-[44px] w-full items-center justify-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-[#141A24] dark:text-slate-100 dark:hover:bg-slate-800"
                    >
                      <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
                        />
                      </svg>
                      <span>Continue with Google</span>
                    </button>

                    <div className="my-5 flex items-center gap-3">
                      <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                      <span className="text-xs text-slate-400">or</span>
                      <div className="h-px flex-1 bg-slate-200 dark:bg-slate-800" />
                    </div>
                  </div>
                )}

                {error && (
                  <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                    {error}
                  </div>
                )}

                {resetSent && mode === 'forgot' && (
                  <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200">
                    <div className="flex items-center gap-1.5 font-medium">
                      <MailCheck className="h-4 w-4 shrink-0" />
                      <span>Check your inbox for a password reset link.</span>
                    </div>
                  </div>
                )}

                <form onSubmit={handleEmailAuthSubmit} className="space-y-4">
                  {mode === 'login' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Username or Email
                      </label>
                      <input
                        type="text"
                        required
                        autoComplete="username"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="@username or you@example.com"
                        className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition-colors focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                      />
                    </div>
                  )}

                  {mode === 'forgot' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Email
                      </label>
                      <input
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition-colors focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                      />
                    </div>
                  )}

                  {mode === 'register' && (
                    <>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Username
                        </label>
                        <div className="relative mt-1.5">
                          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-slate-400">
                            @
                          </span>
                          <input
                            type="text"
                            required
                            minLength={3}
                            maxLength={24}
                            autoComplete="username"
                            value={username}
                            onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                            placeholder="username"
                            className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition-colors focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Display Name
                        </label>
                        <input
                          type="text"
                          required
                          maxLength={50}
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder="Your display name"
                          className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition-colors focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Email <span className="font-normal text-slate-400">(Optional)</span>
                        </label>
                        <input
                          type="email"
                          autoComplete="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="you@example.com (optional)"
                          className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 placeholder:text-slate-400 outline-none transition-colors focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                        />
                        <p className="mt-1 text-[11px] text-slate-400">
                          Optional — saved privately to your profile; you&apos;ll sign in with your @username.
                        </p>
                      </div>

                      <div>
                        <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Profile Picture (Optional)
                        </span>
                        <div className="mt-2 flex items-center gap-3">
                          {AVATAR_PRESETS.map((src) => {
                            const active = selectedAvatar === src;
                            return (
                              <button
                                key={src}
                                type="button"
                                onClick={() => setSelectedAvatar(active ? null : src)}
                                className={`relative h-12 w-12 overflow-hidden rounded-full ring-2 transition-all ${
                                  active
                                    ? 'ring-blue-600 dark:ring-blue-500'
                                    : 'ring-slate-200 hover:ring-slate-300 dark:ring-slate-700'
                                }`}
                              >
                                <img src={src} alt="Avatar preset" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                                {active && (
                                  <span className="absolute inset-0 flex items-center justify-center bg-blue-600/40 text-white">
                                    <Check className="h-4 w-4" />
                                  </span>
                                )}
                              </button>
                            );
                          })}
                          <span className="text-xs text-slate-400">Or upload later</span>
                        </div>
                      </div>
                    </>
                  )}

                  {mode !== 'forgot' && (
                    <div>
                      <div className="flex items-center justify-between">
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Password
                        </label>
                        {mode === 'login' && (
                          <button
                            type="button"
                            onClick={() => switchMode('forgot')}
                            className="text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400"
                          >
                            Forgot password?
                          </button>
                        )}
                      </div>
                      <div className="relative mt-1.5">
                        <input
                          type={showPassword ? 'text' : 'password'}
                          required
                          minLength={8}
                          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="At least 8 characters"
                          className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 pl-3.5 pr-11 text-sm text-slate-900 outline-none transition-colors focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                        >
                          {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                  )}

                  {mode === 'register' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Confirm Password
                      </label>
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        minLength={8}
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Re-enter password"
                        className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 outline-none transition-colors focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50 dark:bg-blue-500 dark:hover:bg-blue-600"
                  >
                    <span>
                      {loading
                        ? 'Please wait...'
                        : mode === 'login'
                          ? 'Sign In'
                          : mode === 'register'
                            ? 'Create Account'
                            : 'Send Reset Link'}
                    </span>
                    {!loading && <ArrowRight className="h-4 w-4" />}
                  </button>
                </form>

                <div className="mt-6 text-center text-sm text-slate-600 dark:text-slate-400">
                  {mode === 'login' && (
                    <>
                      New to INBOX?{' '}
                      <button
                        type="button"
                        onClick={() => switchMode('register')}
                        className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                      >
                        Create account
                      </button>
                    </>
                  )}
                  {(mode === 'register' || mode === 'forgot') && (
                    <>
                      Already have an account?{' '}
                      <button
                        type="button"
                        onClick={() => switchMode('login')}
                        className="font-semibold text-blue-600 hover:underline dark:text-blue-400"
                      >
                        Sign in
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div>
                <h2 className="font-display text-2xl font-bold tracking-tight">Finish setting up INBOX</h2>
                <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
                  Choose a unique username and your display name.
                </p>

                {error && (
                  <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
                    {error}
                  </div>
                )}

                <form onSubmit={handleCompleteOnboarding} className="mt-6 space-y-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Username
                    </label>
                    <div className="relative mt-1.5">
                      <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-slate-400">
                        @
                      </span>
                      <input
                        type="text"
                        required
                        minLength={3}
                        maxLength={24}
                        autoComplete="username"
                        value={username}
                        onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                        placeholder="unique_username"
                        className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3.5 text-sm text-slate-900 outline-none transition-colors focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Display Name
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={50}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Your display name"
                      className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 outline-none transition-colors focus:border-blue-600 focus:bg-white dark:border-slate-800 dark:bg-[#141A24] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-500 dark:focus:bg-[#192130]"
                    />
                  </div>

                  <div>
                    <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Profile Picture (Optional)
                    </span>
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      {pendingGoogleUser?.photoUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedAvatar(
                              selectedAvatar === pendingGoogleUser.photoUrl ? null : pendingGoogleUser.photoUrl
                            )
                          }
                          className={`relative h-12 w-12 overflow-hidden rounded-full ring-2 transition-all ${
                            selectedAvatar === pendingGoogleUser.photoUrl
                              ? 'ring-blue-600 dark:ring-blue-500'
                              : 'ring-slate-200 hover:ring-slate-300 dark:ring-slate-700'
                          }`}
                        >
                          <img
                            src={pendingGoogleUser.photoUrl}
                            alt="Google profile"
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                          {selectedAvatar === pendingGoogleUser.photoUrl && (
                            <span className="absolute inset-0 flex items-center justify-center bg-blue-600/40 text-white">
                              <Check className="h-4 w-4" />
                            </span>
                          )}
                        </button>
                      )}
                      {AVATAR_PRESETS.map((src) => {
                        const active = selectedAvatar === src;
                        return (
                          <button
                            key={src}
                            type="button"
                            onClick={() => setSelectedAvatar(active ? null : src)}
                            className={`relative h-12 w-12 overflow-hidden rounded-full ring-2 transition-all ${
                              active
                                ? 'ring-blue-600 dark:ring-blue-500'
                                : 'ring-slate-200 hover:ring-slate-300 dark:ring-slate-700'
                            }`}
                          >
                            <img src={src} alt="Avatar preset" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                            {active && (
                              <span className="absolute inset-0 flex items-center justify-center bg-blue-600/40 text-white">
                                <Check className="h-4 w-4" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50 dark:bg-blue-500 dark:hover:bg-blue-600"
                  >
                    <span>{loading ? 'Creating profile...' : 'Start Messaging'}</span>
                    {!loading && <ArrowRight className="h-4 w-4" />}
                  </button>
                </form>

                <button
                  type="button"
                  onClick={handleSwitchAccount}
                  className="mt-4 flex min-h-[40px] w-full items-center justify-center gap-2 text-xs font-medium text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Use a different account</span>
                </button>
              </div>
            )}
          </motion.div>

          <div className="text-center text-xs text-slate-400 lg:text-left">
            INBOX Messaging Platform
          </div>
        </div>
      </div>
    </div>
  );
}
