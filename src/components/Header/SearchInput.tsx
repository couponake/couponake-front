"use client";
import React, { useEffect, useRef, useState } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import SearchResults from "../HomePageComponents/SearchResults";
import { useDebounce } from "@uidotdev/usehooks";
import { parseAsString, useQueryState } from "nuqs";
import { toast } from "@/components/ui/custom-toast";
import { SearchResult } from "@/types";
import { Button } from "@heroui/button";
import { useTranslations } from "next-intl";
import { usePathname } from "next/navigation";
import api from "@/lib/api";

const SearchInput = () => {
  const t = useTranslations();
  const pathname = usePathname();
  const [searchQuery, setSearchQuery] = useQueryState("filter", parseAsString);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [prevPathname, setPrevPathname] = useState(pathname);
  const debouncedSearchTerm = useDebounce(searchQuery, 300);
  const prevPathnameRef = useRef(pathname);
  const requestSeqRef = useRef(0);

  const pathnameChanged = prevPathname !== pathname;
  if (pathnameChanged) {
    setPrevPathname(pathname);
    setResults(null);
    setIsSearching(false);
  }

  useEffect(() => {
    if (prevPathnameRef.current !== pathname) {
      prevPathnameRef.current = pathname;
      requestSeqRef.current += 1;
      setResults(null);
      setIsSearching(false);
      if (searchQuery) {
        setSearchQuery(null);
      }
    }
  }, [pathname, searchQuery, setSearchQuery]);

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    setSearchQuery(value);
  };

  const getSearchResults = async () => {
    const requestSeq = ++requestSeqRef.current;
    setIsSearching(true);
    try {
      const data = await api.request.post(`filter`, {
        search: debouncedSearchTerm,
      });
      if (requestSeqRef.current !== requestSeq) return;
      if (data.success) {
        setResults(data.results);
        trackSearch(
          debouncedSearchTerm as string,
          data.results?.length ?? 0
        );
      }
    } catch (error: any) {
      if (requestSeqRef.current !== requestSeq) return;
      if (error.response) {
        // If the server returns a specific error, nothing to do here.
        // toast.error(error.response.data.message || "An error occurred.");
      } else {
        toast.error("Unable to connect to the server.");
      }
      setResults([]);
    } finally {
      if (requestSeqRef.current === requestSeq) {
        setIsSearching(false);
      }
    }
  };

  const handleClearSearch = () => {
    setSearchQuery("");
    setIsSearching(false);
    setResults(null);
  };

  useEffect(() => {
    const searchHN = async () => {
      if (debouncedSearchTerm?.trim()) {
        await getSearchResults();
      } else {
        requestSeqRef.current += 1; // cleared: a late reply must not come back
        setIsSearching(false);
        setResults(null);
      }
    };

    searchHN();
  }, [debouncedSearchTerm]);

  const trackSearch = (
    term: string,
    resultsCount: number
  ) => {
    if (typeof window === "undefined") return;

    (window as any).gtag?.("event", "view_search_result", {
      search_term: term,
      results_count: resultsCount,
      search_location: "header",
    });
  };

  return (
    <>
      <Input
        startContent={<SearchIcon className="size-5" />}
        placeholder={t("search_here")}
        value={(searchQuery as string) ?? ""}
        className="px-2"
        classNames={{
          wrapper: "border-[1px] border-gray-200",
        }}
        isLoading={!pathnameChanged && isSearching}
        endContent={
          <>
            <Button
              onPress={handleClearSearch}
              variant="flat"
              size="sm"
              isIconOnly
              radius="full"
              className={` ${searchQuery ? "visible" : "invisible"}`}
            >
              <XIcon className="size-4" />
            </Button>
          </>
        }
        onChange={handleSearchChange}
      />
      {!pathnameChanged && searchQuery && results && debouncedSearchTerm && (
        <SearchResults onClose={handleClearSearch} results={results} />
      )}
    </>
  );
};

export default SearchInput;
