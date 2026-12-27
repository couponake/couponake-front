"use client";
import ShowCouponDetails from "@/components/Modals/ShowCouponDetails";
import FAQ from "@/components/Pages/Home/FAQ";
import FollowStore from "@/components/StorePageComponents/FollowStore";
import StoreCoupons from "@/components/StorePageComponents/StoreCoupons";
import StoreHeader from "@/components/StorePageComponents/StoreHeader";
import StoreRatingCard from "@/components/StorePageComponents/StoreRatingCard";
import StoreSidePart from "@/components/StorePageComponents/StoreSidePart";
import { Skeleton } from "@/components/ui/skeleton";
import { useStoreData } from "@/hooks/useStoreData";
import {
  getContentDirection,
  secureStoreHtmlLinks,
} from "@/lib/storeHtmlUtils";
import ScrollTracker from "@/services/ScrollPageAnalytics";
import { InfoItem } from "@/types";
import { Button } from "@heroui/button";
import { Divider } from "@heroui/divider";
import { useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import Link from "next/link";
import styles from "@/styles/htmlTablesScroll.module.css";
import Image from "next/image";

import Hero from "../../Home/Hero";
import { Sparkles } from "lucide-react";

declare module "react-window";

const CustomersReviews = dynamic(
  () => import("@/components/Pages/Home/CustomersReviews"),
  {
    loading: () => <Skeleton className="rounded-md w-full h-[400px]" />,
    ssr: false,
  },
);

const ShowStore = ({ slug }: { slug: string }) => {
  const t = useTranslations();
  const locale = useLocale();
  // const setSelectedCoupon = useStore((store) => store.setSelectedCoupon);
  // Fetch store data using React Query
  const { data, isLoading, isError } = useStoreData(slug);

  // Destructure data for easier access
  const {
    store,
    similarStores = [],
    store_reviews = [],
    store_banner = null,
    store_faqs = [],
    store_infos = [],
    side_table = null,
  } = data || {};

  const store_name_lang: string =
    locale === "ar"
      ? (store?.store_name?.split("-")[0] ?? "")
      : store?.store_name?.split("-")[1] || store?.store_name || "";

  // Show loading state
  if (isLoading) {
    return (
      <div className="container pt-5 pb-10">
        <div className="flex flex-col gap-4">
          <div className="h-20 bg-gray-200 rounded-lg animate-pulse" />
          <div className="flex gap-6">
            <div className="w-1/4 h-96 bg-gray-200 rounded-lg animate-pulse hidden md:block" />
            <div className="flex-1 space-y-4">
              <div className="h-40 bg-gray-200 rounded-lg animate-pulse" />
              <div className="h-20 bg-gray-200 rounded-lg animate-pulse" />
              <div className="h-60 bg-gray-200 rounded-lg animate-pulse" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Show error state
  if (isError && !store) {
    return (
      <div className="container pt-6 md:pt-10 lg:pt-10 pb-5 text-center">
        <h2 className="text-2xl font-bold text-red-600 mb-4">
          {t("Error Loading Store")}
        </h2>
        <p className="text-gray-700 mb-4">
          {t("We could not load the store information")}
        </p>
        <Button color="primary" as={Link} href="/stores/" prefetch={false}>
          {t("Browse All Stores")}
        </Button>
      </div>
    );
  }

  // If no store data is available
  if (!store) {
    return (
      <div className="container pt-6 md:pt-10 lg:pt-10 pb-5 text-center">
        <h2 className="text-2xl font-bold text-gray-800 mb-4">
          {t("Store Not Found")}
        </h2>
        <p className="text-gray-700 mb-4">
          {t(
            "The store you are looking for does not exist or has been removed",
          )}
        </p>
        <Button color="primary" as={Link} href="/stores/" prefetch={false}>
          {t("Browse All Stores")}
        </Button>
      </div>
    );
  }

  function makeSafeHtml(content: string | null): { __html: string } {
    return { __html: secureStoreHtmlLinks(content ?? "") };
  }

  return (
    <div id="show store" className="relative">
      <ScrollTracker event_name={`${store?.slug}_page_depth`} />
      <ShowCouponDetails storeName={store?.store_name} storeId={store?.id} />
      <FollowStore links={store?.social_links} storeName={store?.slug} />
      <StoreHeader
        store_id={store.id as number}
        store_slug={store.slug}
        store_image={store.image}
        store_title={store.title}
        store_rate={store.rate}
        store_voters={store.voters}
        store_isInFavorites={store.isInFavorites}
        t={t}
      />
      <section className="container flex flex-col md:flex-row-reverse gap-10 pt-6 md:pt-10 lg:pt-10 pb-5">
        {/* main content */}
        <div className="w-full sm:w-full md:w-fit lg:w-fit xl:w-fit 2xl:w-fit min-h-150 h-fit flex-1 overflow-hidden">
          <StoreRatingCard
            store_id={store?.id as number}
            store_slug={store?.slug}
            store_title={store?.title}
            store_rate={store?.rate}
            store_voters={store?.voters}
            store_isInFavorites={store?.isInFavorites}
            t={t}
          />
          <div className="space-y-5">
            <div className="w-full h-fit text-xs bg-white/75 p-4 rounded-lg flex items-center justify-start gap-2">
              <Sparkles className="h-4 w-4 text-emerald-600" />
              <p>{t("reviewdByCouponakTeam")}</p>
            </div>
            {store?.description && (
              <div
                className="prose max-w-none mb-5"
                dangerouslySetInnerHTML={makeSafeHtml(store?.description)}
              />
            )}
            {store_banner?.some(
              (banner) => banner?.location === "coupon_block",
            ) && (
              <>
                <Hero
                  storeName={store.slug}
                  carouselItemClassName="basis-full md:basis-full lg:basis-full"
                  banners={store_banner?.filter(
                    (banner) => banner?.location === "coupon_block",
                  )}
                  location="coupon_block"
                  className="mt-7"
                />
              </>
            )}
            {store?.about_store && (
              <div className="space-y-5 my-10">
                <div className="w-full h-fit bg-white rounded-md p-4 border-1">
                  <div className="overflow-x-auto overflow-y-hidden px-1 w-full">
                    <div
                      dir="rtl"
                      className={`${styles.prose} prose prose-sm max-w-none leading-relaxed font-almarai [&_*]:font-almarai [&_table]:w-full`}
                      dangerouslySetInnerHTML={makeSafeHtml(store?.about_store)}
                    />
                  </div>
                </div>
              </div>
            )}
            <StoreCoupons
              store_coupons={store?.coupons}
              store_image={store?.image}
            />
            {store?.coupon_image && (
              <div className="flex justify-center">
                <div className="relative w-full max-w-[430px] overflow-hidden rounded-lg shadow-md">
                  <Image
                    src={store.coupon_image}
                    alt={store.slug}
                    width={430}
                    height={241.88}
                    priority
                    sizes="(max-width: 640px) 100vw, (max-width: 1024px) 376px, 430px"
                    className="h-auto w-full object-cover"
                  />
                </div>
              </div>
            )}
            {store_infos?.length > 0 && (
              <div className="space-y-5 pt-5">
                <p className="font-bold text-gray-700 text-lg">
                  {t("aboutStore")} {" " + store?.keywords}
                </p>
                {store_infos?.map((info: InfoItem) => {
                  // 1. Ensure it's an array, then filter out empty/null content
                  const cleanDesc2 = (
                    Array.isArray(info?.description_2) ? info?.description_2 : []
                  ).filter(
                    (item) => item?.content && item?.content.trim() !== "",
                  );

                  // 2. If no valid content blocks exist, skip this InfoItem entirely
                  if (cleanDesc2.length === 0) return null;

                  // 3. Map over the cleaned data
                  return (
                    <div
                      key={info.id}
                      dir={getContentDirection(
                        cleanDesc2.map((item) => item.content).join(" "),
                      )}
                      className="overflow-x-auto overflow-y-hidden h-fit bg-white rounded-md p-4 border-1"
                    >
                      {cleanDesc2.map((item, idx) => (
                        <div
                          key={`desc2-${idx}`}
                          dir={getContentDirection(item.content)}
                          className={`${styles.prose} prose prose-sm max-w-none font-almarai mb-4`}
                          dangerouslySetInnerHTML={makeSafeHtml(item.content)}
                        />
                      ))}
                    </div>
                  );
                })}
              </div>
            )}
            {store_faqs && (
              <FAQ
                title={t("FAQS")}
                className="!pt-0"
                storeName={store_name_lang}
                faqs={store_faqs.filter(
                  (faq) => Number(faq?.store_id) === Number(store?.id),
                )}
              />
            )}
            {store_reviews && store_reviews.length > 0 && (
              <CustomersReviews
                className="max-w-[87vw]"
                reviews={store_reviews}
                page={store?.slug}
              />
            )}
            {store_banner?.some(
              (banner) => banner?.location === "above_texts",
            ) && (
              <>
                <Divider />
                <Hero
                  storeName={store.slug}
                  carouselItemClassName="basis-full md:basis-full lg:basis-full"
                  banners={store_banner?.filter(
                    (banner) => banner?.location === "above_texts",
                  )}
                  location="above_texts"
                  className="mt-7"
                />
                <Divider />
              </>
            )}
            <div className="hidden min-[660px]:block w-full h-fit text-xs bg-white/75 p-4 rounded-lg">
              {t("Affiliate links")}
            </div>
          </div>
        </div>
        <div className="w-full md:w-70 lg:w-80 xl:w-80 2xl:w-100">
          <StoreSidePart
            storeName={store_name_lang}
            storeSlug={store?.slug}
            couponsLength={store?.coupons?.length}
            sideTable={side_table}
            similarStores={similarStores}
            storeBanners={store_banner}
            storeInfo={store_infos}
          />
        </div>
        <div className="min-[660px]:hidden w-full h-fit text-xs bg-white/75 p-4 rounded-lg">
          {t("Affiliate links")}
        </div>
      </section>
    </div>
  );
};

export default ShowStore;
