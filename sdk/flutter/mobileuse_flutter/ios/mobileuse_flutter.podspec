# CocoaPods only globs files under the pod root. Track relative file links so
# concurrent installs never generate, replace or delete files in Pub's Git cache.
Pod::Spec.new do |s|
  s.name             = 'mobileuse_flutter'
  s.version          = '0.1.1'
  s.summary          = 'MobileUse Flutter UI snapshot bridge for iOS simulators.'
  s.description      = 'Integrates Flutter read-only UI snapshots into MobileUse iOS SDK on Debug simulators.'
  s.homepage         = 'https://github.com/MimicHunterZ/MobileUse'
  s.license          = { :type => 'Apache-2.0' }
  s.author           = { 'MobileUse' => 'dev@mobileuse.local' }
  s.source           = { :path => '.' }

  s.platform         = :ios, '15.0'
  s.swift_version    = '6.0'
  s.dependency 'Flutter'

  s.source_files = [
    'mobileuse_flutter/Sources/mobileuse_flutter/**/*.swift',
    'mobileuse_flutter/Sources/MobileUseFlutterObjC/**/*.{h,m}',
    'Native/**/*.{swift,h,m}',
  ]
  s.public_header_files = [
    'mobileuse_flutter/Sources/MobileUseFlutterObjC/include/*.h',
    'Native/MobileUseRuntime/include/*.h',
  ]

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'i386',
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => '$(inherited) MOBILEUSE_SINGLE_MODULE',
    'OTHER_SWIFT_FLAGS' => '$(inherited) -package-name MobileUse',
  }
end
