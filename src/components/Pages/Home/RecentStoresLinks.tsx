import { StoreProps } from "@/types";
import { useTranslations } from "next-intl";
import Link from "next/link";

// Recently added stores as plain text links on the home page, the page Google
// crawls most, so new store pages get discovered fast (Adel 2026-12-06).
const RecentStoresLinks = ({ stores }: { stores: StoreProps[] }) => {
  const t = useTranslations();
  return (
    <section className="container">
      <h2 className="my-5 text-lg font-semibold text-neutral-900 sm:text-xl md:text-2xl">
        {t("Recently added stores")}
      </h2>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-4">
        {stores.map((s) => (
          <li key={s.slug}>
            <Link prefetch={false} href={`/store/${s.slug}/`} className="text-neutral-700 hover:text-main-500">
              {t("Store discount code", { name: (s.store_name || "").replace(/-[a-z0-9].*$/i, "").trim() || s.slug })}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default RecentStoresLinks;
