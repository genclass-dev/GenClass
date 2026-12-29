// swift-tools-version:5.9
import PackageDescription

// GenClass for iPhone, iPad, Mac, Apple TV and Vision Pro apps. No dependencies.
let package = Package(
  name: "GenClass",
  platforms: [.iOS(.v14), .macOS(.v11), .tvOS(.v14), .visionOS(.v1)],
  products: [.library(name: "GenClass", targets: ["GenClass"])],
  targets: [
    .target(name: "GenClassCore", linkerSettings: [.linkedLibrary("z")]),
    .target(name: "GenClass", dependencies: ["GenClassCore"], resources: [.copy("Resources/PrivacyInfo.xcprivacy")]),
    // a small program the tests start and crash on purpose; no app gets it
    .executableTarget(name: "CrashSample", dependencies: ["GenClass"]),
    .testTarget(name: "GenClassTests", dependencies: ["GenClass", "GenClassCore", "CrashSample"]),
  ]
)
