use super::*;

fn release(tag: &str, assets: &[&str]) -> Release {
    Release {
        tag_name: tag.into(),
        draft: false,
        prerelease: false,
        assets: assets
            .iter()
            .map(|&name| Asset { name: name.into(), state: "uploaded".into() })
            .collect(),
    }
}

#[test]
fn compares_versions_and_requires_the_platform_installer() {
    let installed = Version::new(0, 9, 0);
    let assets = ["Nothing-X-Mac-0.10.0-universal.dmg", "Nothing-X-Windows-0.10.0-x64-setup.exe"];
    assert_eq!(
        release("v0.10.0", &assets).status(&installed, "macos"),
        Status::Available("v0.10.0".into())
    );
    assert_eq!(
        release("v0.10.0", &assets[..1]).status(&installed, "windows"),
        Status::InstallerPending
    );
    assert_eq!(
        release("v0.10.0", &["Nothing X Windows.exe"]).status(&installed, "windows"),
        Status::InstallerPending
    );
    assert_eq!(release("v0.9.0", &[]).status(&installed, "macos"), Status::UpToDate);
    assert_eq!(release("v0.8.0", &[]).status(&installed, "macos"), Status::UpToDate);
}

#[test]
fn ignores_unpublished_releases_and_incomplete_assets() {
    let installed = Version::new(0, 2, 0);
    let mut published = release("v0.3.0", &["Nothing-X-Windows-0.3.0-x64-setup.exe"]);
    assert_eq!(published.status(&installed, "windows"), Status::Available("v0.3.0".into()));
    published.assets[0].state = "new".into();
    assert_eq!(published.status(&installed, "windows"), Status::InstallerPending);
    published.draft = true;
    assert_eq!(published.status(&installed, "windows"), Status::UpToDate);
    published.draft = false;
    published.prerelease = true;
    assert_eq!(published.status(&installed, "windows"), Status::UpToDate);
    assert_eq!(release("v0.3.0-rc.1", &[]).status(&installed, "windows"), Status::UpToDate);
    assert_eq!(release("latest", &[]).status(&installed, "windows"), Status::Unavailable);
}

#[test]
fn maps_github_response_errors_to_user_feedback() {
    assert_eq!(http_failure(StatusCode::NOT_FOUND, false), Status::NoRelease);
    assert_eq!(http_failure(StatusCode::TOO_MANY_REQUESTS, false), Status::RateLimited);
    assert_eq!(http_failure(StatusCode::FORBIDDEN, true), Status::RateLimited);
    assert_eq!(http_failure(StatusCode::BAD_GATEWAY, false), Status::Unavailable);
}
