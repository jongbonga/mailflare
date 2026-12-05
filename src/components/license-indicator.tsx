"use client";

// Rondpoint: the UPGRADE pill never renders, on any screen size. This deploy
// runs without a license and its users are clients, so there is nothing to
// upsell. Returning null leaves no element in the top bars, so no flex gap is
// left behind, and the license status is no longer fetched for it.
export function LicenseIndicator() {
	return null;
}
