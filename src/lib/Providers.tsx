"use client";
import { lazy, Suspense, useEffect } from "react";
import { NuqsAdapter } from "nuqs/adapters/react";
import { useLocale } from "next-intl";
import { useSession } from "next-auth/react";
import { useStore } from "@/store";
import { User } from "@/types";
import { HeroUIProvider } from "@heroui/system";
import NextTopLoader from "nextjs-toploader";
import { useRouter } from "next/navigation";
import Cookies from "js-cookie";
import QueryProvider from "./QueryProvider";
import api from "@/lib/api";

const Toaster = lazy(() => import("@/components/ui/custom-toast").then(mod => ({ default: mod.Toaster })));


const Providers = ({ children }: { children: React.ReactNode }) => {
  const router = useRouter();
  const { data: session } = useSession();
  const { user, setUser } = useStore((store) => store);
  const local = useLocale();

  const getUserProfile = async () => {
    const requestedUserId = user?.id;
    if (!requestedUserId) return;
    try {
      const data = await api.request.get(`profile/${requestedUserId}`);
      if (
        !data?.data ||
        typeof data.data !== "object" ||
        Array.isArray(data.data)
      ) {
        return;
      }
      const latest = useStore.getState().user;
      if (!latest || Number(latest.id) !== Number(requestedUserId)) {
        return;
      }
      setUser({
        ...data.data,
        favorites: latest.favorites ?? data.data.favorites,
        token: latest.token,
      });
    } catch (error) {
      console.error("Failed to fetch user profile:", error);
    }
  };

  useEffect(() => {
    if (session?.user && (session.user as User).email) {
      // The session has no favorites and is re-read on every window focus: keep the
      // list the profile already loaded for the same visitor.
      const next = session.user as User;
      const current = useStore.getState().user;
      setUser(
        current && Number(current.id) === Number(next.id)
          ? { ...next, favorites: next.favorites ?? current.favorites }
          : next,
      );
      localStorage.setItem("access_token", session?.user?.token);
      Cookies.set("access_token", session?.user?.token);
    }
  }, [session, setUser]);

  useEffect(() => {
    if (user?.id) getUserProfile();
  }, [user?.id]);

  return (
    <QueryProvider>
      <NuqsAdapter>
        <NextTopLoader
          color="#0E7C86"
          initialPosition={0.08}
          crawlSpeed={200}
          height={3.1}
          crawl
          showSpinner
          easing="ease"
          speed={200}
          shadow="0 0 10px #C6F135,0 0 5px #C6F135"
          template='<div class="bar" role="bar"><div class="peg"></div></div><div class="spinner" role="spinner"><div class="spinner-icon"></div></div>'
          zIndex={1600}
        />
        <HeroUIProvider
          locale={local === "ar" ? "AR-EG" : "en-US"}
          navigate={router.push}
        >
          <Suspense>
            <Toaster />
          </Suspense>
          {children}
        </HeroUIProvider>
      </NuqsAdapter>
    </QueryProvider>
  );
};
export default Providers;
