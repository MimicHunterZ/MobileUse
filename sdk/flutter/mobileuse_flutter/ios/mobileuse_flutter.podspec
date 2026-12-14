require 'fileutils'
require 'pathname'

sync_mobileuse_sources = lambda do |podspec_dir|
  ios_sources = File.expand_path('../../../ios/Sources', podspec_dir)
  mirror_root = File.join(podspec_dir, 'MobileUseSources')

  unless File.directory?(ios_sources)
    next if File.directory?(mirror_root)
    raise "MobileUse iOS sources not found at #{ios_sources}"
  end

  expected = {}
  Dir.glob(File.join(ios_sources, '**', '*.{swift,h,m}')).sort.each do |src|
    rel = Pathname.new(src).relative_path_from(Pathname.new(ios_sources)).to_s
    dst = File.join(mirror_root, rel)
    expected[dst] = src
  end

  if File.directory?(mirror_root)
    Dir.glob(File.join(mirror_root, '**', '*'), File::FNM_DOTMATCH).sort.reverse_each do |entry|
      base = File.basename(entry)
      next if base == '.' || base == '..'
      if File.symlink?(entry) || File.file?(entry)
        File.delete(entry) unless expected.key?(entry)
      elsif File.directory?(entry) && Dir.empty?(entry)
        Dir.rmdir(entry)
      end
    end
  end

  expected.each do |dst, src|
    dst_dir = File.dirname(dst)
    FileUtils.mkdir_p(dst_dir)
    rel_target = Pathname.new(src).relative_path_from(Pathname.new(dst_dir)).to_s
    if File.symlink?(dst)
      next if File.readlink(dst) == rel_target
      File.delete(dst)
    elsif File.exist?(dst)
      File.delete(dst)
    end
    File.symlink(rel_target, dst)
  end
end

# Flutter loads local plugins through ios/.symlinks/plugins/mobileuse_flutter.
# Mirror repo sdk/ios/Sources as relative file symlinks inside the pod root because
# CocoaPods disallows '..' in source_files and Ruby Dir.glob does not traverse directory symlinks.
sync_mobileuse_sources.call(File.dirname(File.realpath(__FILE__)))

Pod::Spec.new do |s|
  s.name             = 'mobileuse_flutter'
  s.version          = '0.1.0'
  s.summary          = 'MobileUse Flutter UI snapshot bridge for iOS simulators.'
  s.description      = 'Integrates Flutter read-only UI snapshots into MobileUse iOS SDK on Debug simulators.'
  s.homepage         = 'https://github.com/MimicHunterZ/MobileUse'
  s.license          = { :type => 'MIT' }
  s.author           = { 'MobileUse' => 'dev@mobileuse.local' }
  s.source           = { :path => '.' }

  s.platform         = :ios, '15.0'
  s.swift_version    = '6.0'
  s.dependency 'Flutter'

  s.source_files = [
    'mobileuse_flutter/Sources/mobileuse_flutter/**/*.swift',
    'mobileuse_flutter/Sources/MobileUseFlutterObjC/**/*.{h,m}',
    'MobileUseSources/**/*.{swift,h,m}',
  ]
  s.public_header_files = [
    'mobileuse_flutter/Sources/MobileUseFlutterObjC/include/*.h',
    'MobileUseSources/MobileUseRuntime/include/*.h',
  ]

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'EXCLUDED_ARCHS[sdk=iphonesimulator*]' => 'i386',
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => '$(inherited) MOBILEUSE_SINGLE_MODULE',
    'OTHER_SWIFT_FLAGS' => '$(inherited) -package-name MobileUse',
  }
end
