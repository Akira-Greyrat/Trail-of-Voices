import { Button, Icon, Logo, type Glyph } from '../components/ui'
import { api } from '../services/api'
import { notify, report } from '../stores/workspace'
import './about.css'

const features: [Glyph, string, string][] = [
  ['separate', '分离提取', '从音视频提取人声，按角色校对台词与切点。'],
  ['speak', '生成配音', '选择音色，调节语气、停顿和表演方式。'],
  ['training', '音色与训练', '整理录音素材，训练和管理自己的音色。'],
  ['book', '有声书与阅读', '为角色分配声音，制作章节，边听边读。'],
]

export function About() {
  const open = (id: string) => api('about/' + id, {}).catch(report)
  return (
    <article className="aboutDesk">
      <header className="aboutBrand">
        <Logo />
        <h1>声の軌跡</h1>
        <span>0.6.9 预览</span>
        <button onClick={() => open('license')}>AGPL-3.0</button>
      </header>
      <div className="aboutStory">
        <h2>
          从一句对白，
          <br />
          到一本有声书。
        </h2>
        <p>在你的电脑上整理声音、制作配音，听见故事里的每个角色。</p>
        <div className="aboutFeatures">
          {features.map(([icon, title, summary]) => (
            <section key={title}>
              <h3>
                <Icon name={icon} />
                {title}
              </h3>
              <p>{summary}</p>
            </section>
          ))}
        </div>
        <div className="aboutActions">
          <Button icon="home" onClick={() => open('home')}>
            项目主页
          </Button>
          <Button
            icon="copy"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText('https://github.com/Akira-Greyrat/Trail-of-Voices')
                notify('已复制项目链接')
              } catch (e) {
                report(e)
              }
            }}
          >
            分享链接
          </Button>
          <Button icon="tone" onClick={() => open('issues')}>
            反馈问题
          </Button>
        </div>
        <section className="aboutSupport">
          <h3>
            <Icon name="heart" />
            支持作者
          </h3>
          <p>谢谢你使用声の軌跡。分享作品、反馈使用中遇到的问题，都是对开发的支持。</p>
          <div className="aboutSponsors">
            <div>
              <strong>微信赞赏</strong>
            </div>
            <div>
              <strong>支付宝</strong>
            </div>
            <div>
              <strong>感谢支持者</strong>
            </div>
          </div>
        </section>
      </div>
    </article>
  )
}
