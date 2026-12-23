import { useEffect } from 'react';
import { Link } from 'react-router';
import { MascotArt } from '../components/MascotArt';
import { useI18n } from '../i18n';

export function NotFoundRoute() {
  const { dict, localizedPath } = useI18n();

  useEffect(() => {
    document.title = dict.notFound.title;
    const desc = document.querySelector('meta[name="description"]');
    if (desc) {
      desc.setAttribute('content', dict.notFound.body);
    }
  }, [dict.notFound.title, dict.notFound.body]);

  return (
    <main className="page-stack not-found">
      <MascotArt variant="mascot" />
      <h1 id="content" tabIndex={-1}>
        {dict.notFound.heading}
      </h1>
      <p className="hero-subhead">{dict.notFound.body}</p>
      <div>
        <Link className="btn btn-primary" to={localizedPath('/image')}>
          {dict.notFound.backButton}
        </Link>
      </div>
    </main>
  );
}
