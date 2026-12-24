import { memo } from "react";

export const StatusBanners = memo(function StatusBanners({
  progressWarning,
  trackerStatus,
  profileError,
  hasActiveProfile,
  onRetryProfiles,
}: {
  progressWarning?: string | null;
  trackerStatus?: string | null;
  profileError?: string | null;
  hasActiveProfile: boolean;
  onRetryProfiles: () => void;
}) {
  if (!progressWarning && !trackerStatus && !profileError) return null;
  return (
    <div className="inline-banners">
      {progressWarning && (
        <div className="banner banner-warn" role="status">
          {progressWarning}
        </div>
      )}
      {trackerStatus && (
        <div
          className="banner banner-info"
          role="status"
          data-testid="tracker-oauth-status"
        >
          {trackerStatus}
        </div>
      )}
      {profileError && (
        <div className="banner banner-error" role="alert">
          <span>{profileError}</span>
          {!hasActiveProfile && (
            <button
              type="button"
              className="action-pill action-pill-secondary action-pill-sm"
              onClick={onRetryProfiles}
            >
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  );
});
