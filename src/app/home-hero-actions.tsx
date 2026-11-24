"use client";

import Link from "next/link";
import { ArrowRight } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { useHomeAuth } from "./home-auth";

export function HomeHeroActions() {
	const { t } = useLanguage();
	const hasUser = !!useHomeAuth();
	if (!hasUser) return null;

	return (
		<div className="mt-8 flex flex-col gap-3 sm:flex-row">
			{hasUser && (
				<Button size="lg" asChild className="rounded-full px-6">
					<Link href="/inbox">
						{t("home.openDashboard")}
						<ArrowRight className="h-4 w-4" />
					</Link>
				</Button>
			)}
			<Button size="lg" variant="outline" asChild className="rounded-full border-neutral-200 bg-white px-6">
				<Link href={hasUser ? "/inbox" : "/login"}>
					{hasUser ? t("home.viewInbox") : t("home.logIn")}
				</Link>
			</Button>
		</div>
	);
}
