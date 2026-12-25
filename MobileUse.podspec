Pod::Spec.new do |s|
  s.name             = 'MobileUse'
  s.version          = '0.1.2'
  s.summary          = 'MobileUse UI inspection and interaction for Debug iOS simulators.'
  s.homepage         = 'https://github.com/MimicHunterZ/MobileUse'
  s.license          = { :type => 'Apache-2.0', :file => 'LICENSE' }
  s.author           = { 'MobileUse' => 'dev@mobileuse.local' }
  s.source           = { :git => "#{s.homepage}.git", :tag => "v#{s.version}" }

  s.platform         = :ios, '15.0'
  s.swift_version    = '6.0'
  s.source_files = 'sdk/ios/Sources/**/*.{swift,h,m}'
  s.public_header_files = 'sdk/ios/Sources/MobileUseRuntime/include/*.h'
  s.preserve_paths = 'sdk/ios/locate/**/*'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => '$(inherited) MOBILEUSE_SINGLE_MODULE',
    'OTHER_SWIFT_FLAGS' => '$(inherited) -package-name MobileUse',
  }
end
