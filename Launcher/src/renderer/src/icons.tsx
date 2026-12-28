/* Liner's own icon sets: Solar (CC BY 4.0, 480 Design) for everything, MingCute (Apache 2.0) for the window and a few glyphs.
 * Every icon is sized by the font size of its parent (1em), so CSS alone decides how big it is. */
import type { ComponentType, SVGProps } from 'react';
import {
  AltArrowRight, Bag4, Bell, Bolt, CheckCircle, ClockCircle, CloseCircle, Cpu, CupStar, UserRounded, DangerCircle, Download, Eye, EyeClosed, FolderOpen,
  Gamepad, History, Keyboard, Home2, InfoCircle, Login2, Logout2, Magnifer, MenuDots, Pallete, Pause, Play, Refresh, Restart, Rocket2,
  Server, Settings, ShieldCheck, Snowflake, SpeedometerMax, SsdRound, Star, Stop, Translation, Tuning2, UndoLeftRound, UserMinus, UserPlus,
  UsersGroupRounded, Waterdrops, Widget,
} from '@solar-icons/react';
import { CheckLine, CloseLine, EditLine, MinimizeLine, PencilRulerLine } from '@mingcute/react';

type Weight = 'Bold' | 'Linear' | 'Outline' | 'BoldDuotone' | 'LineDuotone' | 'Broken';
type SolarIcon = ComponentType<SVGProps<SVGSVGElement> & { size?: number | string; weight?: Weight }>;
export type IconProps = SVGProps<SVGSVGElement> & { weight?: Weight };
export type Icon = ComponentType<IconProps>;

const solar = (Glyph: SolarIcon, fallback: Weight = 'Bold'): Icon =>
  function SolarGlyph({ weight = fallback, ...props }: IconProps) {
    return <Glyph size="1em" weight={weight} aria-hidden {...props} />;
  };
const mingcute = (Glyph: ComponentType<SVGProps<SVGSVGElement> & { size?: number | string }>): Icon =>
  function MingCuteGlyph({ weight: _weight, ...props }: IconProps) {
    return <Glyph size="1em" aria-hidden {...props} />;
  };

export const HomeIcon = solar(Home2);
export const ShopIcon = solar(Bag4);
export const LeaderboardIcon = solar(CupStar);
export const SoloIcon = solar(UserRounded);
export const GameIcon = solar(Gamepad);
export const SettingsIcon = solar(Settings);
export const FriendsIcon = solar(UsersGroupRounded);
export const PlayIcon = solar(Play);
export const PauseIcon = solar(Pause);
export const StopIcon = solar(Stop);
export const OptionsIcon = solar(Tuning2);
export const PerformanceIcon = solar(Bolt);
export const SmoothnessIcon = solar(SpeedometerMax);
export const BubbleIcon = solar(Waterdrops);
export const PreEditIcon = mingcute(EditLine);
export const KeybindsIcon = solar(Keyboard);
export const ResetIcon = solar(UndoLeftRound);
export const ChristmasIcon = solar(Snowflake);
export const SlotsIcon = solar(Widget);
export const SearchIcon = solar(Magnifer, 'Linear');
export const DownloadIcon = solar(Download);
export const FolderIcon = solar(FolderOpen);
export const RefreshIcon = solar(Refresh, 'Linear');
export const VerifyIcon = solar(ShieldCheck);
export const RestartIcon = solar(Restart, 'Linear');
export const SignOutIcon = solar(Logout2);
export const SignInIcon = solar(Login2);
export const LanguageIcon = solar(Translation);
export const LaunchIcon = solar(Rocket2);
export const BellIcon = solar(Bell);
export const SuccessIcon = solar(CheckCircle);
export const ErrorIcon = solar(DangerCircle);
export const InfoIcon = solar(InfoCircle);
export const DismissIcon = solar(CloseCircle);
export const CpuIcon = solar(Cpu);
export const EngineIcon = solar(Server);
export const ChevronIcon = solar(AltArrowRight, 'Linear');
export const MoreIcon = solar(MenuDots);
export const StorageIcon = solar(SsdRound);
export const ClockIcon = solar(ClockCircle, 'Linear');
export const HistoryIcon = solar(History);
export const StarIcon = solar(Star);
export const AppearanceIcon = solar(Pallete);
export const ShowIcon = solar(Eye, 'Linear');
export const HideIcon = solar(EyeClosed, 'Linear');
export const AddFriendIcon = solar(UserPlus);
export const RemoveFriendIcon = solar(UserMinus);
export const BuildIcon = mingcute(PencilRulerLine);
export const CheckIcon = mingcute(CheckLine);
export const CloseIcon = mingcute(CloseLine);
export const MinimizeIcon = mingcute(MinimizeLine);
