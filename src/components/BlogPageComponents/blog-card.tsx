import { Card, CardContent, CardFooter } from '@/components/ui/card';
import { Button } from '@heroui/button';
import { ArrowLeft, ArrowRight, Calendar } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import Image from 'next/image';

interface Blog {
  id: number;
  title: string;
  content: string;
  image: string | null;
  slug: string;
  created_at: string;
  updated_at: string;
  rate: string;
  review: any[];
}

interface BlogCardProps {
  blog: Blog;
}

export default function BlogCard({ blog }: BlogCardProps) {
  const t = useTranslations();
  const locale = useLocale();
  // Function to extract the first paragraph from the HTML content
  // Plain-text excerpt without touching the DOM: BlogCard is now rendered on
  // the server too (/blog/ carries its posts in the HTML), and using the same
  // string-based conversion on both sides keeps server and client markup
  // identical (no hydration mismatch).
  const getExcerpt = (html: string, maxLength = 100) => {
    const text = (html || "")
      .replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/\s+/g, " ")
      .trim();
    return text.length > maxLength
      ? text.substring(0, maxLength) + "..."
      : text;
  };

  const ArrowIcon = () => {
    // Use the appropriate arrow based on text direction
    return locale === "ar" ? (
      <ArrowLeft className="h-4 w-4" />
    ) : (
      <ArrowRight className="h-4 w-4" />
    );
  };

  return (
    <Link
      prefetch={false}
      target="_self"
      href={`/${blog?.slug}`}
      onClick={() => {
        if (typeof (window as any).gtag === "function") {
          (window as any).gtag("event", "blog_click", {
            blog_title: blog?.title,
            blog_id: blog?.id,
            event_category: "Blog",
          });
        }
      }}
    >
      <Card
        className="overflow-hidden h-full flex flex-col hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1 bg-white border-none rounded-xl shadow-md"
        dir="auto"
      >
        {blog?.image && (
          <div className="aspect-video overflow-hidden relative">
            <Image
              src={blog?.image ? encodeURI(blog.image) : "/noPreview.webp"}
              alt={blog?.title || "Blog image"}
              fill
              className="object-cover transition-transform duration-500 hover:scale-110"
              sizes="(max-width: 640px) 100vw, (max-width: 1200px) 50vw, 33vw"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/30 to-transparent opacity-0 hover:opacity-100 transition-opacity duration-300" />
          </div>
        )}

        <CardContent className="flex flex-col gap-2">
          <h2 className="text-xl font-bold line-clamp-3 group-hover:text-primary-600 transition-colors pb-2 pt-5">
            {blog?.title}
          </h2>
          <p className="text-gray-600 line-clamp-3 mb-4 text-sm">
            {getExcerpt(blog?.content, 120)}
          </p>
        </CardContent>

        <CardFooter className="flex justify-between items-center pt-4 border-t">
          <div className="flex items-center text-sm text-gray-500">
            <Calendar className="h-4 w-4 me-2" />
            <span>{new Date(blog?.created_at).toLocaleDateString(
              locale === 'ar' ? 'ar-SA' : 'en-US',
              {
                year: 'numeric',
                month: 'long',
                day: 'numeric',
              }
            )}</span>
          </div>

          <Button endContent={<ArrowIcon />} variant="flat">
            {t("Read more")}
          </Button>
        </CardFooter>
      </Card>
    </Link>
  );
}
