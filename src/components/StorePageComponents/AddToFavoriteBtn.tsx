"use client";
import React, { useState } from "react";
import { toast } from "@/components/ui/custom-toast";
import { useTranslations } from "next-intl";
import { useStore } from "@/store";
import { Button } from "@heroui/button";
import { Heart } from "lucide-react";
import { getSession } from "next-auth/react";
import api from "@/lib/api";
import { getQueryClient } from "@/lib/get-query-client";
import { applySessionUser } from "@/lib/session-user";
import type { favoritesItem, StoreProps, User } from "@/types";

type AddToFavoriteBtnProps = {
  storeId: number;
  isFavoriteInitially?: boolean;
};

const inFlightStoreIds = new Set<number>();

const isStoreInFavorites = (
  favorites: favoritesItem[],
  storeId: number,
): boolean => favorites.some((item) => Number(item?.store?.id) === storeId);

const AddToFavoriteBtn: React.FC<AddToFavoriteBtnProps> = ({
  storeId,
  isFavoriteInitially,
}) => {
  const user = useStore((store) => store.user);
  const setUser = useStore((store) => store.setUser);
  const [loading, setLoading] = useState(false);
  const t = useTranslations();
  const queryClient = getQueryClient();

  const normalizedStoreId = Number(storeId);
  const isFavorite = Array.isArray(user?.favorites)
    ? isStoreInFavorites(user.favorites, normalizedStoreId)
    : Boolean(isFavoriteInitially);

  const toggleFavorite = async () => {
    if (inFlightStoreIds.has(normalizedStoreId)) return;

    const wantsFavorite = !isFavorite;

    inFlightStoreIds.add(normalizedStoreId);
    setLoading(true);
    try {
      let actingUser = useStore.getState().user;
      if (!actingUser) {
        let sessionUser: User | undefined;
        try {
          const session = await getSession();
          sessionUser = session?.user as User | undefined;
        } catch {
          sessionUser = undefined;
        }

        // The page may have loaded the visitor while the session was being read.
        actingUser = sessionUser?.id
          ? applySessionUser(sessionUser, { onlyIfEmpty: true })
          : useStore.getState().user;
        if (!actingUser) {
          toast.error(t("auth.please_login"));
          return;
        }
      }

      const actingUserId = actingUser.id;
      let favorites: favoritesItem[];
      if (Array.isArray(actingUser.favorites)) {
        favorites = actingUser.favorites;
      } else {
        const profile = await api.request.get(`profile/${actingUserId}`);
        const loadedFavorites = profile?.data?.favorites;
        if (!Array.isArray(loadedFavorites)) {
          toast.error(t("common.error_occurred"));
          return;
        }
        favorites = loadedFavorites;
        const currentUser = useStore.getState().user;
        if (!currentUser || Number(currentUser.id) !== Number(actingUserId)) {
          return;
        }
      }

      const alreadyMatches =
        isStoreInFavorites(favorites, normalizedStoreId) === wantsFavorite;

      if (!alreadyMatches) {
        await api.request.post(
          wantsFavorite
            ? "stores/add-to-favorite"
            : "stores/remove-from-favorite",
          { store_id: storeId },
        );
      }

      const latestUser = useStore.getState().user;
      if (latestUser && Number(latestUser.id) === Number(actingUserId)) {
        const baseFavorites = Array.isArray(latestUser.favorites)
          ? latestUser.favorites
          : favorites;
        const nextFavorites = wantsFavorite
          ? isStoreInFavorites(baseFavorites, normalizedStoreId)
            ? baseFavorites
            : [
                ...baseFavorites,
                {
                  id: normalizedStoreId,
                  store: { id: normalizedStoreId } as StoreProps,
                  created_at: new Date().toISOString(),
                },
              ]
          : baseFavorites.filter(
              (item) => Number(item?.store?.id) !== normalizedStoreId,
            );

        setUser({
          ...latestUser,
          favorites: nextFavorites,
        });
      }

      toast.success(
        t(wantsFavorite ? "Added to favorites" : "Removed from favorites"),
      );
      queryClient.invalidateQueries({
        queryKey: ["user", actingUserId],
      });
    } catch (error) {
      toast.error(t("common.error_occurred"));
      console.error(error);
    } finally {
      inFlightStoreIds.delete(normalizedStoreId);
      setLoading(false);
    }
  };

  return (
    <Button
      name="favorite"
      title="Favorite"
      color={isFavorite ? "primary" : "secondary"}
      isIconOnly
      radius="full"
      onPress={toggleFavorite}
      isLoading={loading}
    >
      <Heart
        size={26}
        className={isFavorite ? "fill-red-500" : "text-main-500"}
      />
    </Button>
  );
};

export default AddToFavoriteBtn;
