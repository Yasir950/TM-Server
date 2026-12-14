import type { Metadata } from "next";
import { APP_NAME } from "@/lib/brand";
import { ReviewsPage } from "@/components/site/Reviews";

export const metadata: Metadata = {
  title: "Reviews",
  description: `Read what teams say about ${APP_NAME}, and share your own experience.`,
};

export default function Reviews() {
  return <ReviewsPage />;
}
